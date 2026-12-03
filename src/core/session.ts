/**
 * One scan: shadow copy, dev server and browser. The session stays alive after
 * the report is built so individual areas can be traced to their cause.
 */
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Browser } from 'playwright-core';
import { isolateCause, toLocations } from './attribute';
import { launchBrowser } from './browser';
import { capturePage, type Capture, type CaptureTarget } from './capture';
import { collectChanges, revertContent, type ChangeUnit, type FileChange } from './changes';
import { changeMask, countMarked, dilate, findRegions, matchScore, renderHighlight, unionMask, type Mask } from './diff';
import { findRepoRoot, listChanges, resolveCommit } from './git';
import { crop, decodePng, encodePng } from './png';
import { discoverRoutes } from './routes';
import { detectApp, startDevServer, startStaticServer, type DevServer } from './server';
import { findPackageDirs, safeRemove, ShadowWorkspace, WORK_DIR } from './shadow';
import type { Attribution, Logger, PixelWhyConfig, ProgressReporter, ScanReport, ViewResult } from './types';
import { exists, mapLimit, matchesAny, newId, sha1, sleep, throwIfAborted } from './util';

/** Share of the changed pixels a test render must reproduce. */
const MATCH_SCORE = 0.95;
const REPORTS_KEPT = 5;
/** Pages rendered at the same time. */
const PARALLEL_CAPTURES = 3;

export interface ScanOptions {
  signal?: AbortSignal;
  progress?: ProgressReporter;
  logger?: Logger;
}

export interface RevertStep {
  file: string;
  /** Working-copy content seen by the scan, used to refuse overwriting newer edits. */
  expected: Buffer | null;
  content: Buffer | null;
}

interface Runtime {
  shadow: ShadowWorkspace;
  server: DevServer;
  browser: Browser;
  storageState?: string;
  settleMs: number;
}

/** A capture without its decoded pixels, to keep memory low. */
type Shot = Omit<Capture, 'image'>;

interface ViewState {
  result: ViewResult;
  target: CaptureTarget;
  before: Shot;
  after: Shot;
  noise: Mask;
}

const silentLogger: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined };

const targetKey = (t: CaptureTarget) => `${t.route}\n${t.viewport.name}\n${t.colorScheme}`;
const describeTarget = (t: CaptureTarget) =>
  `${t.route} (${t.viewport.name}${t.colorScheme === 'dark' ? ', dark' : ''})`;
const strip = ({ image: _image, ...shot }: Capture): Shot => shot;

function dependenciesChanged(change: FileChange): boolean {
  if (path.posix.basename(change.file) !== 'package.json') return false;
  const read = (content: Buffer | null) => {
    try {
      const pkg = JSON.parse(content?.toString('utf8') ?? '{}') as Record<string, unknown>;
      return JSON.stringify([pkg.dependencies, pkg.devDependencies]);
    } catch {
      return '';
    }
  };
  return read(change.base) !== read(change.next);
}

export class ScanSession {
  private readonly views = new Map<string, ViewState>();
  private readonly units = new Map<string, ChangeUnit>();
  /** Test renders by view and edit set, so areas on the same page share them. */
  private readonly renders = new Map<string, Shot>();
  private queue: Promise<unknown> = Promise.resolve();
  private runtime: Runtime | undefined;

  private constructor(
    readonly report: ScanReport,
    private readonly config: PixelWhyConfig,
    private readonly changes: FileChange[] = [],
  ) {
    for (const change of changes) for (const unit of change.units) this.units.set(unit.id, unit);
  }

  /** True while the dev server and browser are running, so causes can be traced. */
  get live(): boolean {
    return this.runtime !== undefined;
  }

  static async start(directory: string, config: PixelWhyConfig, options: ScanOptions = {}): Promise<ScanSession> {
    const { signal } = options;
    const progress = options.progress ?? (() => undefined);
    const logger = options.logger ?? silentLogger;
    const startedAt = Date.now();

    progress('Looking for changes');
    const repoRoot = await findRepoRoot(directory);
    const commit = await resolveCommit(repoRoot, config.baseRef);
    const gitChanges = (await listChanges(repoRoot, commit)).filter(
      (change) => !matchesAny(change.file, config.exclude) && !change.file.split('/').includes('node_modules'),
    );
    const id = newId();
    const report: ScanReport = {
      id,
      createdAt: new Date().toISOString(),
      repoRoot,
      appDirectory: '',
      framework: '',
      baseRef: config.baseRef,
      baseCommit: commit,
      changedFiles: [],
      views: [],
      warnings: [],
      durationMs: 0,
      outputDirectory: '',
    };
    const nothingToCheck = () => {
      report.warnings.push(`No changes to check: your files match ${config.baseRef}.`);
      return new ScanSession(report, config);
    };
    if (gitChanges.length === 0) return nothingToCheck();

    const app = await detectApp(repoRoot, config.appDirectory, config.startCommand);
    report.framework = app.framework;
    report.appDirectory = app.directory;
    throwIfAborted(signal);

    progress(`Creating a shadow copy of ${commit.slice(0, 7)}`);
    const shadow = await ShadowWorkspace.create(repoRoot, commit, id);
    let server: DevServer | undefined;
    let browser: Browser | undefined;
    try {
      const packageDirs = await findPackageDirs(repoRoot);
      if (app.directory && !packageDirs.includes(app.directory)) packageDirs.push(app.directory);
      await shadow.linkDependencies(packageDirs);
      await shadow.copyExtras(['', app.directory], config.copyFiles);

      const { changes, warnings } = await collectChanges(repoRoot, shadow.root, commit, gitChanges);
      report.warnings.push(...warnings);
      if (changes.length === 0) {
        await shadow.dispose();
        return nothingToCheck();
      }
      report.changedFiles = changes.map((c) => ({ file: c.file, status: c.status, edits: c.units.length }));
      if (changes.some(dependenciesChanged)) {
        report.warnings.push('Dependencies in package.json changed. Both versions use your installed node_modules.');
      }
      if (await exists(path.join(shadow.root, '.gitmodules'))) {
        report.warnings.push('Git submodules are not included in the shadow copy.');
      }
      throwIfAborted(signal);

      const appRoot = path.join(shadow.root, app.directory);
      progress(app.framework === 'static' ? 'Serving your static site' : `Starting your ${app.framework} dev server`);
      server =
        app.framework === 'static'
          ? await startStaticServer(appRoot)
          : await startDevServer({
              app,
              cwd: appRoot,
              command: config.startCommand,
              timeoutMs: config.serverTimeoutSeconds * 1000,
              logger,
              signal,
            });

      progress('Opening the browser');
      browser = await launchBrowser(config);

      const outputDirectory = path.join(repoRoot, WORK_DIR, 'reports', id);
      await mkdir(outputDirectory, { recursive: true });
      await pruneReports(path.dirname(outputDirectory), REPORTS_KEPT);
      report.outputDirectory = outputDirectory;

      const session = new ScanSession(report, config, changes);
      session.runtime = {
        shadow,
        server,
        browser,
        storageState: config.storageState ? path.resolve(repoRoot, config.storageState) : undefined,
        settleMs: app.framework === 'static' ? 0 : config.settleDelayMs,
      };
      await session.captureAll({ ...options, progress });
      report.durationMs = Date.now() - startedAt;
      await session.save();
      logger.info(`Scan finished in ${report.durationMs} ms.`);
      return session;
    } catch (error) {
      await browser?.close().catch(() => undefined);
      await server?.stop().catch(() => undefined);
      await shadow.dispose().catch(() => undefined);
      throw error;
    }
  }

  private requireRuntime(): Runtime {
    if (!this.runtime) throw new Error('This scan session has ended. Run a new scan.');
    return this.runtime;
  }

  private allUnits(): ChangeUnit[] {
    return this.changes.flatMap((change) => change.units);
  }

  private shoot(target: CaptureTarget, signal?: AbortSignal, collectLinks = false): Promise<Capture> {
    const runtime = this.requireRuntime();
    return capturePage(runtime.browser, runtime.server.url, target, this.config, {
      signal,
      collectLinks,
      storageState: runtime.storageState,
    });
  }

  private async applyState(units: readonly ChangeUnit[], signal?: AbortSignal): Promise<void> {
    const runtime = this.requireRuntime();
    const writes = await runtime.shadow.apply(this.changes, units);
    if (writes > 0 && runtime.settleMs > 0) await sleep(runtime.settleMs, signal);
    if (runtime.server.hasExited()) {
      throw new Error(`The dev server stopped unexpectedly.\n${runtime.server.logTail()}`);
    }
  }

  private async captureAll(options: ScanOptions & { progress: ProgressReporter }): Promise<void> {
    const { config } = this;
    const { signal, progress } = options;
    const serverUrl = this.requireRuntime().server.url;
    const before = new Map<string, { shot: Shot; noise: Mask }>();
    const after = new Map<string, Shot>();
    const links: string[] = [];

    const targetsFor = (routes: readonly string[]): CaptureTarget[] =>
      routes.flatMap((route) =>
        config.viewports.flatMap((viewport) =>
          config.colorSchemes.map((colorScheme) => ({ route, viewport, colorScheme })),
        ),
      );

    // Each "before" page is rendered twice; pixels that differ between the two are noise.
    const captureBefore = async (targets: CaptureTarget[]) => {
      let done = 0;
      const found = await mapLimit(targets, PARALLEL_CAPTURES, async (target) => {
        const first = await this.shoot(target, signal, config.discoverRoutes);
        const second = await this.shoot(target, signal);
        const noise = dilate(changeMask(first.image, second.image, config.threshold), 2);
        before.set(targetKey(target), { shot: strip(first), noise });
        progress(`Before your change: ${describeTarget(target)}, ${++done} of ${targets.length}`);
        return first.links;
      });
      links.push(...found.flat());
    };
    const captureAfter = async (targets: CaptureTarget[]) => {
      let done = 0;
      const found = await mapLimit(targets, PARALLEL_CAPTURES, async (target) => {
        const capture = await this.shoot(target, signal, config.discoverRoutes);
        after.set(targetKey(target), strip(capture));
        progress(`After your change: ${describeTarget(target)}, ${++done} of ${targets.length}`);
        return capture.links;
      });
      links.push(...found.flat());
    };

    let routes = [...new Set(config.routes)].slice(0, config.maxRoutes);
    await this.applyState([], signal);
    await captureBefore(targetsFor(routes));
    if (config.discoverRoutes) {
      const found = discoverRoutes(links, serverUrl, routes, config.maxRoutes);
      await captureBefore(targetsFor(found));
      routes = [...routes, ...found];
    }

    progress('Applying your changes to the shadow copy');
    await this.applyState(this.allUnits(), signal);
    let targets = targetsFor(routes);
    links.length = 0;
    await captureAfter(targets);

    const nothingChanged = targets.every((target) => {
      const key = targetKey(target);
      return before.get(key)!.shot.png.equals(after.get(key)!.png);
    });
    if (nothingChanged && this.requireRuntime().settleMs > 0) {
      progress('Giving the dev server more time to rebuild');
      await sleep(this.requireRuntime().settleMs * 2, signal);
      await captureAfter(targets);
    }

    // Pages that only exist (or are only linked) after the change.
    if (config.discoverRoutes) {
      const found = discoverRoutes(links, serverUrl, routes, config.maxRoutes);
      if (found.length) {
        const extra = targetsFor(found);
        await this.applyState([], signal);
        await captureBefore(extra);
        await this.applyState(this.allUnits(), signal);
        await captureAfter(extra);
        targets = [...targets, ...extra];
      }
    }

    for (const [index, target] of targets.entries()) {
      throwIfAborted(signal);
      progress(`Comparing ${describeTarget(target)}`);
      const baseline = before.get(targetKey(target))!;
      const current = after.get(targetKey(target))!;
      const beforeImage = decodePng(baseline.shot.png);
      const afterImage = decodePng(current.png);
      let noise = baseline.noise;
      let mask = changeMask(beforeImage, afterImage, config.threshold, noise);
      if (countMarked(mask) > 0) {
        // A second "after" render removes pixels that flicker in the new version.
        const again = await this.shoot(target, signal);
        noise = unionMask(noise, dilate(changeMask(afterImage, again.image, config.threshold), 2));
        mask = changeMask(beforeImage, afterImage, config.threshold, noise);
      }

      const id = `v${index + 1}`;
      const regions = findRegions(mask, { minPixels: config.minRegionPixels });
      const warnings = [...new Set([...baseline.shot.warnings, ...current.warnings])];
      if (baseline.shot.broken) warnings.push(`Before your change: ${baseline.shot.broken}`);
      if (current.broken) warnings.push(`After your change: ${current.broken}`);
      for (const error of new Set(current.errors)) {
        if (!baseline.shot.errors.includes(error)) warnings.push(`New page error after your change: ${error}`);
      }
      const file = (name: string) => path.join(this.report.outputDirectory, `${id}-${name}.png`);
      const images = { before: file('before'), after: file('after'), highlight: file('after') };
      await writeFile(images.before, baseline.shot.png);
      await writeFile(images.after, current.png);
      if (regions.length) {
        images.highlight = file('highlight');
        await writeFile(images.highlight, encodePng(renderHighlight(afterImage, mask)));
      }

      const result: ViewResult = {
        id,
        route: target.route,
        viewport: target.viewport,
        colorScheme: target.colorScheme,
        width: mask.width,
        height: mask.height,
        beforeSize: { width: beforeImage.width, height: beforeImage.height },
        afterSize: { width: afterImage.width, height: afterImage.height },
        changedPixels: countMarked(mask),
        regions: regions.map((region, i) => ({
          ...region,
          id: `${id}-r${i + 1}`,
          signature: sha1(
            `${targetKey(target)}\n${region.x},${region.y},${region.width},${region.height}\n${sha1(crop(afterImage, region).data)}`,
          ),
        })),
        images,
        warnings,
      };
      this.report.views.push(result);
      this.views.set(id, { result, target, before: baseline.shot, after: current, noise });
    }
  }

  /** Traces one changed area back to the lines that caused it. Calls are queued. */
  explain(viewId: string, regionId: string, options: ScanOptions = {}): Promise<Attribution> {
    const task = this.queue.then(() => this.runExplain(viewId, regionId, options));
    this.queue = task.catch(() => undefined);
    return task;
  }

  private async runExplain(viewId: string, regionId: string, { signal, progress }: ScanOptions): Promise<Attribution> {
    this.requireRuntime();
    const state = this.views.get(viewId);
    const region = state?.result.regions.find((r) => r.id === regionId);
    if (!state || !region) throw new Error('That area is not part of this scan.');

    const startedAt = Date.now();
    const everything = this.allUnits();
    const beforeImage = decodePng(state.before.png);
    const afterImage = decodePng(state.after.png);
    const render = async (subset: ChangeUnit[]): Promise<Shot> => {
      const key = `${viewId}|${subset.map((unit) => unit.id).sort().join(',')}`;
      let shot = this.renders.get(key);
      if (!shot) {
        await this.applyState(subset, signal);
        shot = strip(await this.shoot(state.target, signal));
        this.renders.set(key, shot);
      }
      return shot;
    };
    const reproduces = async (subset: ChangeUnit[]): Promise<boolean> => {
      throwIfAborted(signal);
      const candidate = await render(subset);
      if (candidate.broken && !state.after.broken) return false;
      const image = decodePng(candidate.png);
      return matchScore(beforeImage, afterImage, image, region, this.config.threshold, state.noise) >= MATCH_SCORE;
    };

    try {
      const isolation = await isolateCause(everything, reproduces, {
        maxRuns: this.config.maxAttributionRuns,
        onRun: (run, edits) =>
          progress?.(
            edits === 0
              ? `Check ${run}: rendering without your edits`
              : `Check ${run}: rendering with ${edits} of your ${edits === 1 ? 'edit' : 'edits'}`,
          ),
      });
      for (const unit of isolation.units) this.units.set(unit.id, unit);
      const attribution: Attribution = {
        confidence: isolation.confidence,
        locations: toLocations(isolation.units),
        unitIds: isolation.units.map((unit) => unit.id),
        testRuns: isolation.runs,
        durationMs: Date.now() - startedAt,
        note: isolation.note,
      };
      region.attribution = attribution;
      await this.save();
      return attribution;
    } finally {
      await this.applyState(everything).catch(() => undefined);
    }
  }

  /** New file contents that undo only the given edits in the working copy. */
  planRevert(unitIds: readonly string[]): RevertStep[] {
    const byFile = new Map<string, ChangeUnit[]>();
    for (const id of unitIds) {
      const unit = this.units.get(id);
      if (!unit) throw new Error('These edits are not part of this scan.');
      byFile.set(unit.file, [...(byFile.get(unit.file) ?? []), unit]);
    }
    return [...byFile].map(([file, units]) => {
      const change = this.changes.find((c) => c.file === file)!;
      return { file, expected: change.next, content: revertContent(change, units) };
    });
  }

  async save(): Promise<void> {
    if (!this.report.outputDirectory) return;
    await writeFile(path.join(this.report.outputDirectory, 'report.json'), JSON.stringify(this.report, null, 2));
  }

  async dispose(): Promise<void> {
    const runtime = this.runtime;
    if (!runtime) return;
    this.runtime = undefined;
    await runtime.browser.close().catch(() => undefined);
    await this.queue;
    await runtime.server.stop().catch(() => undefined);
    await runtime.shadow.dispose().catch(() => undefined);
  }
}

async function pruneReports(directory: string, keep: number): Promise<void> {
  const entries = (await readdir(directory).catch(() => [])).sort();
  for (const name of entries.slice(0, Math.max(0, entries.length - keep))) {
    await safeRemove(path.join(directory, name)).catch(() => undefined);
  }
}

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import * as vscode from 'vscode';
import { explainLargest } from '../core/check';
import { DEFAULT_CONFIG, normalizeConfig } from '../core/config';
import { agentPrompt, changedViews, formatReport, headline } from '../core/report';
import { ScanSession, type RevertStep } from '../core/session';
import type { Logger, PixelWhyConfig, ProgressReporter, RegionResult, ScanReport, ViewResult } from '../core/types';
import { CancelledError, errorMessage } from '../core/util';

export interface Selection {
  viewId: string;
  regionId?: string;
}

export interface ProgressEvent {
  viewId?: string;
  regionId?: string;
  text: string;
}

export interface ScanRequest {
  interactive?: boolean;
  routes?: string[];
  folder?: vscode.WorkspaceFolder;
  token?: vscode.CancellationToken;
  rethrow?: boolean;
}

export interface AgentRequest {
  routes?: string[];
  explain?: boolean;
  maxExplanations?: number;
}

const ACCEPTED_KEY = 'pixelwhy.accepted';
const MAX_ACCEPTED = 500;

export class Controller implements vscode.Disposable {
  private session: ScanSession | undefined;
  private current: ScanReport | undefined;
  private running: AbortController | undefined;
  private idleTimer: NodeJS.Timeout | undefined;

  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private readonly progressed = new vscode.EventEmitter<ProgressEvent>();
  readonly onDidProgress = this.progressed.event;
  private readonly reportRequested = new vscode.EventEmitter<Selection | undefined>();
  readonly onDidRequestReport = this.reportRequested.event;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly logger: Logger,
    private readonly showLog: () => void,
  ) {
    void this.setContext();
  }

  get report(): ScanReport | undefined {
    return this.current;
  }

  get busy(): boolean {
    return this.running !== undefined;
  }

  /** True while causes can still be traced for the current report. */
  get live(): boolean {
    return !!this.session?.live && this.session.report === this.current;
  }

  readConfig(scope?: vscode.Uri): PixelWhyConfig {
    const settings = vscode.workspace.getConfiguration('pixelwhy', scope);
    const raw: Record<string, unknown> = {};
    for (const key of Object.keys(DEFAULT_CONFIG)) raw[key] = settings.get(key);
    return normalizeConfig(raw);
  }

  private async pickFolder(): Promise<vscode.WorkspaceFolder | undefined> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (folders.length <= 1) return folders[0];
    const active = vscode.window.activeTextEditor?.document.uri;
    const fromEditor = active && vscode.workspace.getWorkspaceFolder(active);
    return fromEditor ?? vscode.window.showWorkspaceFolderPick({ placeHolder: 'Which project should PixelWhy scan?' });
  }

  private async setContext(): Promise<void> {
    await vscode.commands.executeCommand('setContext', 'pixelwhy.busy', this.busy);
    await vscode.commands.executeCommand('setContext', 'pixelwhy.hasReport', !!this.current?.views.length);
  }

  private notify(): void {
    void this.setContext();
    this.changed.fire();
  }

  /** Runs one operation at a time with a cancellable progress notification. */
  private async exclusive<T>(
    title: string,
    location: vscode.ProgressLocation,
    token: vscode.CancellationToken | undefined,
    task: (signal: AbortSignal, progress: ProgressReporter) => Promise<T>,
    event: Omit<ProgressEvent, 'text'> = {},
  ): Promise<T> {
    const abort = new AbortController();
    this.running = abort;
    this.notify();
    const external = token?.onCancellationRequested(() => abort.abort());
    if (token?.isCancellationRequested) abort.abort();
    try {
      return await vscode.window.withProgress({ location, title, cancellable: true }, (progress, uiToken) => {
        uiToken.onCancellationRequested(() => abort.abort());
        return task(abort.signal, (text) => {
          progress.report({ message: text });
          this.progressed.fire({ ...event, text });
          this.logger.info(text);
        });
      });
    } finally {
      external?.dispose();
      this.running = undefined;
      this.notify();
    }
  }

  private reportFailure(error: unknown): void {
    if (error instanceof CancelledError) {
      void vscode.window.showInformationMessage('PixelWhy was cancelled.');
      return;
    }
    const message = errorMessage(error);
    this.logger.error(message);
    void vscode.window
      .showErrorMessage(`PixelWhy: ${message.split('\n')[0]}`, 'Show Log', 'Open Settings')
      .then((choice) => {
        if (choice === 'Show Log') this.showLog();
        if (choice === 'Open Settings') void vscode.commands.executeCommand('pixelwhy.openSettings');
      });
  }

  async scan(request: ScanRequest = {}): Promise<ScanReport | undefined> {
    if (this.busy) {
      if (request.rethrow) throw new Error('Another PixelWhy operation is running. Try again when it finishes.');
      void vscode.window.showInformationMessage('PixelWhy is already working.');
      return undefined;
    }
    const folder = request.folder ?? (await this.pickFolder());
    if (!folder) {
      const message = 'Open a project folder to scan it with PixelWhy.';
      if (request.rethrow) throw new Error(message);
      void vscode.window.showWarningMessage(message);
      return undefined;
    }
    await vscode.workspace.saveAll(false);
    const config = this.readConfig(folder.uri);
    if (request.routes?.length) {
      config.routes = request.routes.map((r) => (r.startsWith('/') ? r : `/${r}`));
      config.discoverRoutes = false;
    }

    try {
      const report = await this.exclusive(
        'PixelWhy',
        request.interactive === false ? vscode.ProgressLocation.Window : vscode.ProgressLocation.Notification,
        request.token,
        async (signal, progress) => {
          await this.endSession();
          const session = await ScanSession.start(folder.uri.fsPath, config, { signal, progress, logger: this.logger });
          this.session = session;
          this.current = session.report;
          this.applyAccepted(session.report);
          this.restartIdleTimer(folder.uri);
          return session.report;
        },
      );
      if (request.interactive) {
        if (changedViews(report).length) this.reportRequested.fire(undefined);
        else void vscode.window.showInformationMessage(`PixelWhy: ${headline(report)}`);
      }
      return report;
    } catch (error) {
      if (request.rethrow) throw error;
      this.reportFailure(error);
      return undefined;
    }
  }

  async explain(viewId: string, regionId: string): Promise<void> {
    if (this.busy) {
      void vscode.window.showInformationMessage('PixelWhy is already working.');
      return;
    }
    const session = this.session;
    if (!session || !this.live) {
      void vscode.window
        .showInformationMessage('The scan session has ended. Scan again to trace causes.', 'Scan Again')
        .then((choice) => choice && this.scan({ interactive: true }));
      return;
    }
    clearTimeout(this.idleTimer);
    try {
      await this.exclusive(
        'PixelWhy is tracing the cause',
        vscode.ProgressLocation.Window,
        undefined,
        (signal, progress) => session.explain(viewId, regionId, { signal, progress, logger: this.logger }),
        { viewId, regionId },
      );
    } catch (error) {
      this.reportFailure(error);
    } finally {
      this.restartIdleTimer();
    }
  }

  /** Used by the chat tool: scan, trace the largest areas and answer in text. */
  async checkForAgent(request: AgentRequest, token: vscode.CancellationToken): Promise<string> {
    try {
      const report = await this.scan({ interactive: false, routes: request.routes, token, rethrow: true });
      const session = this.session;
      const count = request.explain === false ? 0 : Math.min(10, Math.max(0, request.maxExplanations ?? 3));
      if (report && session && count > 0) {
        await this.exclusive('PixelWhy is tracing causes', vscode.ProgressLocation.Window, token, (signal, progress) =>
          explainLargest(session, count, { signal, progress, logger: this.logger }),
        );
      }
      return report ? formatReport(report) : 'PixelWhy did not run.';
    } catch (error) {
      this.logger.error(errorMessage(error));
      return `PixelWhy could not complete the check: ${errorMessage(error)}`;
    }
  }

  cancel(): void {
    this.running?.abort();
  }

  async stop(): Promise<void> {
    this.cancel();
    await this.endSession();
    this.notify();
    void vscode.window.showInformationMessage('PixelWhy stopped its server and removed the shadow copy.');
  }

  private find(viewId: string, regionId: string): { view: ViewResult; region: RegionResult } | undefined {
    const view = this.current?.views.find((v) => v.id === viewId);
    const region = view?.regions.find((r) => r.id === regionId);
    return view && region ? { view, region } : undefined;
  }

  async openLocation(file: string, line: number, endLine: number): Promise<void> {
    const report = this.current;
    if (!report) return;
    const target = path.resolve(report.repoRoot, file);
    if (!target.startsWith(report.repoRoot + path.sep)) return;
    try {
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(target));
      const first = Math.min(Math.max(line - 1, 0), document.lineCount - 1);
      const last = Math.min(Math.max(endLine - 1, first), document.lineCount - 1);
      const range = new vscode.Range(first, 0, last, document.lineAt(last).text.length);
      const editor = await vscode.window.showTextDocument(document, {
        viewColumn: vscode.ViewColumn.One,
        preview: true,
        selection: range,
      });
      editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
      const highlight = vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        backgroundColor: new vscode.ThemeColor('editor.findMatchHighlightBackground'),
      });
      editor.setDecorations(highlight, [range]);
      setTimeout(() => highlight.dispose(), 4000);
    } catch {
      void vscode.window.showInformationMessage(`${file} cannot be opened. It may have been deleted by the change.`);
    }
  }

  async revert(viewId: string, regionId: string): Promise<void> {
    const found = this.find(viewId, regionId);
    const attribution = found?.region.attribution;
    const report = this.current;
    if (!report || !attribution?.unitIds.length) return;
    if (!this.session || !this.live) {
      void vscode.window.showInformationMessage('Scan again before reverting.');
      return;
    }

    let plan: RevertStep[];
    try {
      plan = this.session.planRevert(attribution.unitIds);
    } catch (error) {
      this.reportFailure(error);
      return;
    }
    for (const step of plan) {
      const target = path.join(report.repoRoot, step.file);
      const current = await readFile(target).catch(() => null);
      const unsaved = vscode.workspace.textDocuments.some((d) => d.uri.fsPath === target && d.isDirty);
      const unchanged = current === null ? step.expected === null : !!step.expected && current.equals(step.expected);
      if (unsaved || !unchanged) {
        const choice = await vscode.window.showWarningMessage(
          `${step.file} changed after the scan, so nothing was reverted. Scan again first.`,
          'Scan Again',
        );
        if (choice) await this.scan({ interactive: true });
        return;
      }
    }

    const summary = attribution.locations.map((l) => `${l.file}:${l.line}`).join(', ');
    const choice = await vscode.window.showWarningMessage(
      `Revert the change at ${summary}?`,
      { modal: true, detail: 'Only these edits are undone. Other changes stay. Use Undo in the editor to restore them.' },
      'Revert',
    );
    if (choice !== 'Revert') return;

    try {
      await this.writeRevert(report.repoRoot, plan);
    } catch (error) {
      this.reportFailure(error);
      return;
    }
    const next = await vscode.window.showInformationMessage('Reverted. Scan again to confirm the result.', 'Scan Again');
    if (next) await this.scan({ interactive: true });
  }

  private async writeRevert(repoRoot: string, plan: readonly RevertStep[]): Promise<void> {
    const edit = new vscode.WorkspaceEdit();
    const toSave: vscode.TextDocument[] = [];
    for (const step of plan) {
      const uri = vscode.Uri.file(path.join(repoRoot, step.file));
      if (step.content === null) {
        edit.deleteFile(uri, { ignoreIfNotExists: true });
        continue;
      }
      const text = step.content.toString('utf8');
      // Binary or non-UTF-8 files are written byte for byte.
      if (step.expected === null || !Buffer.from(text, 'utf8').equals(step.content)) {
        await vscode.workspace.fs.writeFile(uri, step.content);
        continue;
      }
      const document = await vscode.workspace.openTextDocument(uri);
      const everything = new vscode.Range(
        document.positionAt(0),
        document.positionAt(document.getText().length),
      );
      edit.replace(uri, everything, text.replace(/^\uFEFF/, ''));
      toSave.push(document);
    }
    if (!(await vscode.workspace.applyEdit(edit))) throw new Error('The editor could not apply the revert.');
    for (const document of toSave) await document.save();
  }

  async accept(viewId: string, regionId: string): Promise<void> {
    const found = this.find(viewId, regionId);
    if (!found) return;
    const accepted = !found.region.accepted;
    found.region.accepted = accepted;
    const stored = this.context.workspaceState.get<string[]>(ACCEPTED_KEY, []);
    const others = stored.filter((s) => s !== found.region.signature);
    const next = accepted ? [...others, found.region.signature].slice(-MAX_ACCEPTED) : others;
    await this.context.workspaceState.update(ACCEPTED_KEY, next);
    await this.session?.save().catch(() => undefined);
    this.notify();
  }

  private applyAccepted(report: ScanReport): void {
    const accepted = new Set(this.context.workspaceState.get<string[]>(ACCEPTED_KEY, []));
    for (const view of report.views) {
      for (const region of view.regions) if (accepted.has(region.signature)) region.accepted = true;
    }
  }

  private promptFor(viewId: string, regionId: string): string | undefined {
    const found = this.find(viewId, regionId);
    return found && this.current ? agentPrompt(this.current, found.view, found.region) : undefined;
  }

  async copyPrompt(viewId: string, regionId: string): Promise<void> {
    const prompt = this.promptFor(viewId, regionId);
    if (!prompt) return;
    await vscode.env.clipboard.writeText(prompt);
    void vscode.window.showInformationMessage('Prompt copied. Paste it into your AI agent.');
  }

  async askChat(viewId: string, regionId: string): Promise<void> {
    const prompt = this.promptFor(viewId, regionId);
    if (!prompt) return;
    try {
      await vscode.commands.executeCommand('workbench.action.chat.open', { query: prompt, isPartialQuery: true });
    } catch {
      await this.copyPrompt(viewId, regionId);
    }
  }

  private restartIdleTimer(scope?: vscode.Uri): void {
    clearTimeout(this.idleTimer);
    if (!this.session) return;
    const minutes = vscode.workspace.getConfiguration('pixelwhy', scope).get<number>('keepServerMinutes', 15);
    this.idleTimer = setTimeout(() => {
      if (this.busy) {
        this.restartIdleTimer(scope);
        return;
      }
      void this.endSession().then(() => this.notify());
    }, Math.max(1, minutes) * 60_000);
  }

  private async endSession(): Promise<void> {
    clearTimeout(this.idleTimer);
    const session = this.session;
    this.session = undefined;
    await session?.dispose();
  }

  async shutdown(): Promise<void> {
    this.cancel();
    await this.endSession();
  }

  dispose(): void {
    void this.shutdown();
    this.changed.dispose();
    this.progressed.dispose();
    this.reportRequested.dispose();
  }
}

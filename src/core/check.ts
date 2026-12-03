import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { findRepoRoot, listChanges, resolveCommit } from './git';
import { crop, decodePng, encodePng, type Image } from './png';
import { changedViews, formatReport, openRegions } from './report';
import { ScanSession, type ScanOptions } from './session';
import type { PixelWhyConfig, RegionResult, ScanReport, ViewResult } from './types';
import { matchesAny, sha1, throwIfAborted } from './util';

export interface CheckOptions extends ScanOptions {
  explain?: boolean;
  maxExplanations?: number;
  includeImages?: boolean;
}

interface Area {
  view: ViewResult;
  region: RegionResult;
}

/** Largest areas first, covering as many different pages as possible. */
export function largestAreas(report: ScanReport, count: number): Area[] {
  const all = changedViews(report)
    .flatMap((view) => openRegions(view).map((region) => ({ view, region })))
    .sort((a, b) => b.region.pixels - a.region.pixels);
  const picked: Area[] = [];
  const routes = new Set<string>();
  for (const area of all) {
    if (picked.length >= count) break;
    if (!routes.has(area.view.route)) {
      picked.push(area);
      routes.add(area.view.route);
    }
  }
  for (const area of all) if (picked.length < count && !picked.includes(area)) picked.push(area);
  return picked;
}

export async function explainLargest(session: ScanSession, count: number, options: ScanOptions = {}): Promise<void> {
  const areas = largestAreas(session.report, count).filter((area) => !area.region.attribution);
  for (const [i, { view, region }] of areas.entries()) {
    throwIfAborted(options.signal);
    options.progress?.(`Tracing area ${i + 1} of ${areas.length} on ${view.route}`);
    await session.explain(view.id, region.id, options);
  }
}

/** Two images next to each other with a magenta divider. */
export function sideBySide(left: Image, right: Image, gap = 8): Image {
  const width = left.width + gap + right.width;
  const height = Math.max(left.height, right.height);
  const data = new Uint8Array(width * height * 4).fill(255);
  const blit = (image: Image, offset: number) => {
    for (let y = 0; y < image.height; y++) {
      const row = image.data.subarray(y * image.width * 4, (y + 1) * image.width * 4);
      data.set(row, (y * width + offset) * 4);
    }
  };
  blit(left, 0);
  blit(right, left.width + gap);
  for (let y = 0; y < height; y++) {
    for (let x = left.width; x < left.width + gap; x++) data.set([255, 45, 125, 255], (y * width + x) * 4);
  }
  return { width, height, data };
}

/** Before (left) and after (right) close-ups of the largest changed areas. */
export async function comparisonImages(report: ScanReport, count: number): Promise<Buffer[]> {
  const images: Buffer[] = [];
  for (const { view, region } of largestAreas(report, count)) {
    const padding = 32;
    const rect = {
      x: Math.max(0, region.x - padding),
      y: Math.max(0, region.y - padding),
      width: Math.min(region.width + padding * 2, 640),
      height: Math.min(region.height + padding * 2, 640),
    };
    const before = decodePng(await readFile(view.images.before));
    const after = decodePng(await readFile(view.images.after));
    images.push(encodePng(sideBySide(crop(before, rect), crop(after, rect))));
  }
  return images;
}

export async function runCheck(
  directory: string,
  config: PixelWhyConfig,
  options: CheckOptions = {},
): Promise<{ text: string; images: Buffer[] }> {
  const session = await ScanSession.start(directory, config, options);
  try {
    if (options.explain !== false) await explainLargest(session, options.maxExplanations ?? 3, options);
    const images = options.includeImages ? await comparisonImages(session.report, 3) : [];
    return { text: formatReport(session.report), images };
  } finally {
    await session.dispose();
  }
}

/** Changes whenever the set or content of changed files changes. Empty when there are no changes. */
export async function changeFingerprint(directory: string, config: PixelWhyConfig): Promise<string> {
  const root = await findRepoRoot(directory);
  const commit = await resolveCommit(root, config.baseRef);
  const changes = (await listChanges(root, commit)).filter((c) => !matchesAny(c.file, config.exclude));
  if (!changes.length) return '';
  const parts = await Promise.all(
    changes.map(async ({ file, status }) => {
      const info = await stat(path.join(root, file)).catch(() => null);
      return `${status} ${file} ${info?.size ?? 0} ${info?.mtimeMs ?? 0}`;
    }),
  );
  return sha1([commit, ...parts].join('\n'));
}

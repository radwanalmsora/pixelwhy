import path from 'node:path';
import type { Attribution, Confidence, RegionResult, ScanReport, ViewResult } from './types';

export const CONFIDENCE_LABELS: Record<Confidence, string> = {
  confirmed: 'Confirmed cause',
  sufficient: 'Sufficient cause',
  incomplete: 'Narrowed down',
  unstable: 'Unstable area',
};

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

export function openRegions(view: ViewResult): RegionResult[] {
  return view.regions.filter((region) => !region.accepted);
}

export function changedViews(report: ScanReport): ViewResult[] {
  return report.views.filter((view) => openRegions(view).length > 0);
}

/** 1-based position of an area on its view. Stable, even when other areas are marked as intended. */
export function regionNumber(view: ViewResult, region: RegionResult): number {
  return view.regions.indexOf(region) + 1;
}

export function viewLabel(view: ViewResult): string {
  const scheme = view.colorScheme === 'dark' ? ', dark' : '';
  return `${view.route} at ${view.viewport.name} (${view.viewport.width}px${scheme})`;
}

export function headline(report: ScanReport): string {
  if (!report.views.length) return report.warnings[0] ?? 'Nothing to compare.';
  const changed = changedViews(report);
  if (!changed.length) return `No visual changes in ${plural(report.views.length, 'view')}.`;
  const areas = changed.reduce((sum, view) => sum + openRegions(view).length, 0);
  return `${changed.length} of ${plural(report.views.length, 'view')} look different (${plural(areas, 'changed area')}).`;
}

function diffLines(attribution: Attribution, limit: number): string[] {
  const lines: string[] = [];
  for (const location of attribution.locations) {
    const range = location.endLine > location.line ? `${location.line}-${location.endLine}` : `${location.line}`;
    const what = location.kind === 'create' ? ' (new file)' : location.kind === 'delete' ? ' (deleted file)' : '';
    lines.push(`${location.file}:${range}${what}`);
    lines.push(...location.removed.slice(0, limit).map((l) => `- ${l}`));
    lines.push(...location.added.slice(0, limit).map((l) => `+ ${l}`));
  }
  return lines;
}

/** Report for terminals and AI agents. */
export function formatReport(report: ScanReport): string {
  const out = [
    `PixelWhy compared the working copy with ${report.baseRef} (${report.baseCommit.slice(0, 7)}).`,
    headline(report),
  ];
  if (report.changedFiles.length) {
    out.push('', 'Changed files:', ...report.changedFiles.map((c) => `  ${c.file} (${c.status})`));
  }
  for (const view of changedViews(report)) {
    out.push('', viewLabel(view), `  Before: ${view.images.before}`, `  After:  ${view.images.after}`);
    for (const region of openRegions(view)) {
      out.push(`  Area ${regionNumber(view, region)}: ${region.width}x${region.height}px at x=${region.x}, y=${region.y}`);
      if (!region.attribution) continue;
      out.push(`    ${CONFIDENCE_LABELS[region.attribution.confidence]}:`);
      out.push(...diffLines(region.attribution, 8).map((l) => `      ${l}`));
      if (region.attribution.note) out.push(`    Note: ${region.attribution.note}`);
    }
  }
  const unchanged = report.views.filter((view) => !changedViews(report).includes(view));
  if (unchanged.length && report.views.length > unchanged.length) {
    out.push('', `Unchanged: ${unchanged.map(viewLabel).join('; ')}.`);
  }
  const warnings = [
    ...report.warnings.filter((w) => report.views.length > 0 || w !== report.warnings[0]),
    ...report.views.flatMap((view) => view.warnings.map((w) => `${viewLabel(view)}: ${w}`)),
  ];
  if (warnings.length) out.push('', 'Warnings:', ...warnings.map((w) => `  ${w}`));
  return out.join('\n');
}

/** A self-contained request an AI agent can act on. */
export function agentPrompt(report: ScanReport, view: ViewResult, region: RegionResult): string {
  const out = [
    'PixelWhy found a visual change that needs your attention.',
    '',
    `Page: ${viewLabel(view)}`,
    `Area ${regionNumber(view, region)}: ${region.width}x${region.height}px at x=${region.x}, y=${region.y}`,
    `Screenshot before: ${path.normalize(view.images.before)}`,
    `Screenshot after: ${path.normalize(view.images.after)}`,
  ];
  if (region.attribution?.locations.length) {
    out.push(
      '',
      `${CONFIDENCE_LABELS[region.attribution.confidence]}, verified by re-rendering subsets of the changes:`,
      '```diff',
      ...diffLines(region.attribution, 20),
      '```',
    );
  } else {
    out.push('', 'Changed files:', ...report.changedFiles.map((c) => `- ${c.file}`));
  }
  out.push(
    '',
    'If this change was not intended, fix it without undoing the intended changes, then run the PixelWhy check again.',
  );
  return out.join('\n');
}

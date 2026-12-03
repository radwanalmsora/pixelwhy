/** Scans the demo site after a typical "AI restyle" edit, for the README screenshots. */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeConfig } from '../../src/core/config';
import { ScanSession } from '../../src/core/session';
import type { ScanReport } from '../../src/core/types';

export interface DemoResult {
  root: string;
  report: ScanReport;
  /** The area traced to its cause, and the same report before it was traced. */
  selected: { viewId: string; regionId: string };
  untraced: ScanReport;
  cleanup(): void;
}

export async function runDemo(packageRoot: string): Promise<DemoResult> {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pixelwhy-demo-'));
  cpSync(path.join(packageRoot, 'examples', 'demo-site'), root, { recursive: true });
  rmSync(path.join(root, 'README.md'));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=PixelWhy', '-c', 'user.email=demo@example.com', ...args], { cwd: root, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'Initial site');

  const edit = (file: string, from: string, to: string) => {
    const target = path.join(root, file);
    const text = readFileSync(target, 'utf8');
    if (!text.includes(from)) throw new Error(`Demo edit not found in ${file}: ${from}`);
    writeFileSync(target, text.replace(from, to));
  };
  edit('styles.css', '  background: var(--brand);', '  background: #7c3aed;');
  edit('styles.css', '  border-radius: 12px;\n  padding: 24px;', '  border-radius: 12px;\n  padding: 56px 24px;');
  edit('index.html', 'Write, link and find', 'Capture, connect and find');

  const session = await ScanSession.start(root, normalizeConfig({}));
  const view = session.report.views.find((v) => v.route === '/pricing.html' && v.viewport.name === 'Desktop');
  if (!view?.regions.length) throw new Error('The demo scan found no changes on the pricing page.');
  const region = view.regions.reduce((a, b) => (b.pixels > a.pixels ? b : a));
  const untraced = JSON.parse(JSON.stringify(session.report)) as ScanReport;
  await session.explain(view.id, region.id);
  const report = JSON.parse(JSON.stringify(session.report)) as ScanReport;
  await session.dispose();
  return { root, report, selected: { viewId: view.id, regionId: region.id }, untraced, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

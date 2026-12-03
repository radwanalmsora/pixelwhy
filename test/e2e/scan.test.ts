/** End-to-end tests: real git repositories, a real browser, real dev servers. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { launchBrowser } from '../../src/core/browser';
import { explainLargest, largestAreas } from '../../src/core/check';
import { normalizeConfig } from '../../src/core/config';
import { ScanSession } from '../../src/core/session';
import { copyDemoSite, git, initRepo } from '../helpers';

const config = (overrides: Record<string, unknown> = {}) =>
  normalizeConfig({ viewports: [{ name: 'Desktop', width: 1000, height: 700 }], ...overrides });

function replaceIn(root: string, file: string, from: string, to: string): void {
  const target = path.join(root, file);
  const before = readFileSync(target, 'utf8');
  assert.ok(before.includes(from), `${file} should contain: ${from}`);
  writeFileSync(target, before.replace(from, to));
}

/** The kind of change an AI agent makes: restyle the buttons, and accidentally widen every card. */
function restyle(root: string): void {
  replaceIn(root, 'styles.css', '  background: var(--brand);', '  background: #7c3aed;');
  replaceIn(root, 'styles.css', '  border-radius: 12px;\n  padding: 24px;', '  border-radius: 12px;\n  padding: 56px 24px;');
  replaceIn(root, 'index.html', 'Write, link and find', 'Capture, connect and find');
}

async function browserAvailable(): Promise<boolean> {
  try {
    await (await launchBrowser(config())).close();
    return true;
  } catch {
    return false;
  }
}

test('a static site: scan, trace the cause, plan a revert, clean up', { timeout: 240_000 }, async (t) => {
  if (!(await browserAvailable())) return t.skip('no Chromium-based browser is installed');
  const root = copyDemoSite();
  restyle(root);
  const statusBefore = git(root, 'status', '--porcelain');

  const session = await ScanSession.start(root, config());
  try {
    const { report } = session;
    assert.equal(report.framework, 'static');
    assert.deepEqual(report.changedFiles.map((f) => f.file).sort(), ['index.html', 'styles.css']);
    const routes = report.views.map((v) => v.route);
    assert.ok(routes.includes('/') && routes.includes('/pricing.html'), `routes: ${routes}`);

    const pricing = report.views.find((v) => v.route === '/pricing.html')!;
    assert.ok(pricing.regions.length > 0, 'the pricing page changed');
    const area = pricing.regions.reduce((a, b) => (b.pixels > a.pixels ? b : a));
    const attribution = await session.explain(pricing.id, area.id);
    assert.equal(attribution.confidence, 'confirmed');
    const padding = attribution.locations.find((l) => l.added.includes('  padding: 56px 24px;'));
    assert.ok(padding, 'the widened padding is named');
    assert.equal(padding.file, 'styles.css');
    assert.equal(padding.line, 98);
    assert.deepEqual(padding.removed, ['  padding: 24px;']);

    // Reverting exactly the traced edits restores those lines and leaves everything else alone.
    const [step] = session.planRevert(attribution.unitIds);
    const restored = step!.content!.toString('utf8');
    assert.ok(restored.includes('  padding: 24px;\n}'));
    assert.ok(!restored.includes('padding: 56px 24px'));
    assert.equal(restored, git(root, 'show', 'HEAD:styles.css'), 'both traced edits were reverted and nothing else changed');

    // Another area on the same page reuses the renders and finds its own cause.
    const buttons = report.views.find((v) => v.route === '/')!;
    const text = buttons.regions.find((r) => r.y < 300 && r.height < 40);
    if (text) {
      const answer = await session.explain(buttons.id, text.id);
      assert.equal(answer.locations[0]?.file, 'index.html');
    }
  } finally {
    await session.dispose();
  }
  assert.equal(git(root, 'status', '--porcelain'), statusBefore, 'the project files are untouched');
  assert.deepEqual(readdirSync(path.join(root, '.pixelwhy', 'work')), [], 'the shadow copy is removed');
});

test('nothing to scan when the files match the base', { timeout: 60_000 }, async () => {
  const root = copyDemoSite();
  const session = await ScanSession.start(root, config());
  assert.equal(session.report.views.length, 0);
  assert.match(session.report.warnings[0]!, /No changes to check/);
  assert.equal(session.live, false);
  await session.dispose();
});

test('a dev server started by a custom command is used and stopped', { timeout: 240_000 }, async (t) => {
  if (!(await browserAvailable())) return t.skip('no Chromium-based browser is installed');
  const root = initRepo({
    'package.json': '{ "name": "tiny", "private": true }\n',
    'server.mjs': [
      "import http from 'node:http';",
      "import { readFileSync, existsSync } from 'node:fs';",
      "const port = Number(process.argv[2]);",
      "http.createServer((req, res) => {",
      "  const file = req.url === '/' ? 'index.html' : req.url.slice(1);",
      "  if (!existsSync(file)) { res.writeHead(404); return res.end(); }",
      "  res.writeHead(200, { 'content-type': file.endsWith('.css') ? 'text/css' : 'text/html' });",
      "  res.end(readFileSync(file));",
      "}).listen(port, '127.0.0.1', () => console.log(`ready on http://127.0.0.1:${port}/`));",
    ].join('\n'),
    'index.html': '<link rel="stylesheet" href="app.css"><h1>Hello</h1><button class="go">Go</button>\n',
    'app.css': 'body { font: 16px sans-serif; margin: 24px; }\n.go {\n  background: #2563eb;\n  color: white;\n  padding: 8px 16px;\n}\n',
  });
  replaceIn(root, 'app.css', '  background: #2563eb;', '  background: #dc2626;');

  const session = await ScanSession.start(root, config({ startCommand: 'node server.mjs {port}', discoverRoutes: false }));
  try {
    assert.equal(session.report.framework, 'custom');
    const view = session.report.views[0]!;
    assert.equal(view.regions.length, 1);
    const attribution = await session.explain(view.id, view.regions[0]!.id);
    assert.equal(attribution.confidence, 'confirmed');
    assert.equal(attribution.locations[0]!.file, 'app.css');
    assert.deepEqual(attribution.locations[0]!.added, ['  background: #dc2626;']);
  } finally {
    await session.dispose();
  }
  assert.equal(session.live, false);
  assert.deepEqual(readdirSync(path.join(root, '.pixelwhy', 'work')), []);
});

test('the largest areas are explained first, one per page', { timeout: 240_000 }, async (t) => {
  if (!(await browserAvailable())) return t.skip('no Chromium-based browser is installed');
  const root = copyDemoSite();
  restyle(root);
  const session = await ScanSession.start(root, config());
  try {
    await explainLargest(session, 2);
    const explained = session.report.views.flatMap((v) => v.regions).filter((r) => r.attribution);
    assert.equal(explained.length, 2);
    const areas = largestAreas(session.report, 2);
    assert.notEqual(areas[0]!.view.route, areas[1]!.view.route);
  } finally {
    await session.dispose();
  }
});

test('the MCP server answers over stdio with text and images', { timeout: 240_000 }, async (t) => {
  if (!(await browserAvailable())) return t.skip('no Chromium-based browser is installed');
  const root = copyDemoSite();
  restyle(root);
  const child = spawn(process.execPath, [path.resolve('out', 'mcp.js')], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = createInterface({ input: child.stdout });
  const answers = new Map<number, (message: any) => void>();
  lines.on('line', (line) => {
    const message = JSON.parse(line);
    answers.get(message.id)?.(message);
  });
  let id = 0;
  const call = (method: string, params: object) =>
    new Promise<any>((resolve) => {
      answers.set(++id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  try {
    await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    const result = await call('tools/call', {
      name: 'check_visual_changes',
      arguments: { routes: ['/pricing.html'], maxExplanations: 1 },
    });
    assert.notEqual(result.result.isError, true, JSON.stringify(result.result.content));
    const text = result.result.content.find((c: any) => c.type === 'text').text as string;
    assert.match(text, /Confirmed cause/);
    assert.match(text, /styles\.css:98/);
    assert.ok(result.result.content.some((c: any) => c.type === 'image' && c.mimeType === 'image/png'));
  } finally {
    child.stdin.end();
    await new Promise((resolve) => child.once('exit', resolve));
  }
  assert.ok(existsSync(path.join(root, 'styles.css')));
  assert.deepEqual(readdirSync(path.join(root, '.pixelwhy', 'work')), []);
});


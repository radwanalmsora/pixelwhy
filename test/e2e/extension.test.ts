/** Runs the real extension against a mocked VS Code API, a real browser and a real repository. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { launchBrowser } from '../../src/core/browser';
import { normalizeConfig } from '../../src/core/config';
import { copyDemoSite, git } from '../helpers';
import { createVscodeMock, installVscodeMock } from './vscode-mock';

const packageRoot = process.cwd();

async function browserAvailable(): Promise<boolean> {
  try {
    await (await launchBrowser(normalizeConfig())).close();
    return true;
  } catch {
    return false;
  }
}

async function until(check: () => boolean, label: string, timeout = 120_000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

test('the manifest and the extension agree', { timeout: 60_000 }, async () => {
  const root = copyDemoSite();
  const mock = createVscodeMock({ root, packageRoot });
  installVscodeMock(mock.vscode);
  const extension = await import('../../src/extension');
  extension.activate(mock.context as never);
  try {
    const declared = mock.manifest.contributes.commands.map((c: { command: string }) => c.command);
    for (const command of declared) assert.ok(mock.state.commands.has(command), `${command} is registered`);
    for (const tool of mock.manifest.contributes.languageModelTools) assert.ok(mock.state.tools.has(tool.name), `${tool.name} is registered`);
    const views = mock.manifest.contributes.views.pixelwhy.map((v: { id: string }) => v.id);
    assert.deepEqual(views, ['pixelwhy.results']);
    assert.equal(mock.state.treeProvider.getChildren().length, 0, 'the tree is empty before a scan');
    assert.match(mock.state.statusBar.text, /PixelWhy/);
    assert.equal(mock.state.statusBar.command, 'pixelwhy.scan');
  } finally {
    await extension.deactivate();
  }
});

test('scan, trace, revert and agent tool through the extension', { timeout: 300_000 }, async (t) => {
  if (!(await browserAvailable())) return t.skip('no Chromium-based browser is installed');
  const root = copyDemoSite();
  const edit = (file: string, from: string, to: string) => {
    const target = path.join(root, file);
    const text = readFileSync(target, 'utf8');
    assert.ok(text.includes(from));
    require('node:fs').writeFileSync(target, text.replace(from, to));
  };
  edit('styles.css', '  background: var(--brand);', '  background: #7c3aed;');
  edit('styles.css', '  border-radius: 12px;\n  padding: 24px;', '  border-radius: 12px;\n  padding: 56px 24px;');

  const mock = createVscodeMock({
    root,
    packageRoot,
    settings: { viewports: [{ name: 'Desktop', width: 1000, height: 700 }] },
    answers: { warning: 'Revert' },
  });
  installVscodeMock(mock.vscode);
  const extension = await import('../../src/extension');
  extension.activate(mock.context as never);
  const { state } = mock;
  try {
    // 1. Scan from the command palette command.
    await state.commands.get('pixelwhy.scan')!();
    assert.equal(state.panels.length, 1, 'the report panel opened');
    const panel = state.panels[0];
    panel.send({ type: 'ready' });
    const stateMessage = () => [...state.posted].reverse().find((m) => m.type === 'state');
    const report = stateMessage().report;
    assert.ok(report.views.length >= 2);
    assert.match(report.views[0].images.before, /^vscode-resource:/, 'images are served through the webview');
    assert.equal(stateMessage().live, true);
    assert.match(state.statusBar.text, /PixelWhy: \d+/);
    const roots = state.treeProvider.getChildren();
    assert.ok(roots.length > 0 && roots.every((n: { kind: string }) => n.kind === 'view'));

    // 2. The webview asks to trace the biggest area on the pricing page.
    const pricing = report.views.find((v: any) => v.route === '/pricing.html');
    const area = pricing.regions.reduce((a: any, b: any) => (b.pixels > a.pixels ? b : a));
    panel.send({ type: 'explain', viewId: pricing.id, regionId: area.id });
    await until(() => stateMessage().report.views.find((v: any) => v.id === pricing.id).regions.find((r: any) => r.id === area.id).attribution, 'the trace');
    const traced = stateMessage().report.views.find((v: any) => v.id === pricing.id).regions.find((r: any) => r.id === area.id);
    assert.equal(traced.attribution.confidence, 'confirmed');
    const [first] = state.treeProvider.getChildren({ kind: 'view', view: pricing });
    assert.match(state.treeProvider.getTreeItem(first).label, /styles\.css:\d+/);

    // 3. Opening the cause jumps to the file.
    panel.send({ type: 'open', file: 'styles.css', line: 98, endLine: 98 });
    await until(() => state.shown.length > 0, 'the editor');
    assert.equal(state.shown[0]!.file, path.join(root, 'styles.css'));

    // 4. Copying the prompt and marking an area as intended.
    panel.send({ type: 'copyPrompt', viewId: pricing.id, regionId: area.id });
    await until(() => state.clipboard.length > 0, 'the clipboard');
    assert.match(state.clipboard, /styles\.css:98/);
    assert.match(state.clipboard, /```diff/);

    // 5. Reverting the traced lines restores the file, but only those lines.
    panel.send({ type: 'revert', viewId: pricing.id, regionId: area.id });
    await until(() => state.messages.some((m) => m.text.startsWith('Reverted')), 'the revert');
    const original = git(root, 'show', 'HEAD:styles.css');
    assert.equal(readFileSync(path.join(root, 'styles.css'), 'utf8'), original);

    // 6. A second revert on a file that changed after the scan is refused.
    panel.send({ type: 'revert', viewId: pricing.id, regionId: area.id });
    await until(() => state.messages.some((m) => /changed after the scan/.test(m.text)), 'the refusal');

    // 7. Marking an area as intended hides it from the open count.
    const other = report.views.flatMap((v: any) => v.regions.map((r: any) => ({ v, r }))).find(({ r }: any) => r.id !== area.id);
    panel.send({ type: 'accept', viewId: other.v.id, regionId: other.r.id });
    await until(() => stateMessage().report.views.find((v: any) => v.id === other.v.id).regions.find((r: any) => r.id === other.r.id).accepted === true, 'accept');
    assert.equal((mock.context.workspaceState.get('pixelwhy.accepted', []) as unknown[]).length, 1);

    // 8. The chat tool scans again and answers with text for the agent.
    edit('styles.css', '  border-radius: 12px;\n  padding: 24px;', '  border-radius: 12px;\n  padding: 56px 24px;');
    const tool = state.tools.get('pixelwhy_check');
    const prepared = tool.prepareInvocation({ input: {} });
    assert.match(prepared.confirmationMessages.title, /PixelWhy/);
    const result = await tool.invoke({ input: { routes: ['/pricing.html'], maxExplanations: 1 } }, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) });
    assert.match(result.content[0].value, /Confirmed cause/);
    assert.match(result.content[0].value, /styles\.css:98/);

    // 9. Connecting an agent writes a stable launcher and copies the command.
    await state.commands.get('pixelwhy.connectAgent')!();
    const launcher = path.join(mock.globalStorage, 'pixelwhy-mcp.js');
    assert.ok(existsSync(launcher));
    assert.match(readFileSync(launcher, 'utf8'), /dist.mcp\.js/);
    assert.equal(state.clipboard, `claude mcp add pixelwhy -- node "${launcher}"`);
  } finally {
    await extension.deactivate();
  }
  assert.deepEqual(readdirSync(path.join(root, '.pixelwhy', 'work')), [], 'all shadow copies are removed on shutdown');
});

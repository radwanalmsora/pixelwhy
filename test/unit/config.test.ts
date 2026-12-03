import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_CONFIG, normalizeConfig, readWorkspaceSettings, stripJsonc } from '../../src/core/config';
import { tempDir, write } from '../helpers';

test('defaults are complete and safe', () => {
  const config = normalizeConfig();
  assert.deepEqual(config, normalizeConfig({}));
  assert.equal(config.baseRef, 'HEAD');
  assert.deepEqual(config.routes, ['/']);
  assert.equal(config.viewports.length, 2);
  assert.equal(config.threshold, DEFAULT_CONFIG.threshold);
});

test('values are clamped and malformed input falls back to defaults', () => {
  const config = normalizeConfig({
    maxRoutes: 9999,
    threshold: -3,
    settleDelayMs: 'slow',
    routes: ['pricing', '/docs', 7, ''],
    colorSchemes: ['dark', 'sepia', 'dark'],
    browser: 'firefox',
    viewports: [{ name: 'Tiny', width: 10, height: 10 }, { name: 'Laptop', width: 1440.4, height: 900 }, 'x'],
  });
  assert.equal(config.maxRoutes, 50);
  assert.equal(config.threshold, 0);
  assert.equal(config.settleDelayMs, DEFAULT_CONFIG.settleDelayMs);
  assert.deepEqual(config.routes, ['/pricing', '/docs']);
  assert.deepEqual(config.colorSchemes, ['dark']);
  assert.equal(config.browser, 'auto');
  assert.deepEqual(config.viewports, [{ name: 'Laptop', width: 1440, height: 900 }]);
});

test('stripJsonc removes comments and trailing commas but keeps strings', () => {
  const text = `{
    // a comment
    "pixelwhy.routes": ["/a", "/b",], /* block */
    "url": "http://example.com//path", "quote": "say \\"hi\\" // not a comment",
  }`;
  const parsed = JSON.parse(stripJsonc(text));
  assert.deepEqual(parsed['pixelwhy.routes'], ['/a', '/b']);
  assert.equal(parsed.url, 'http://example.com//path');
  assert.equal(parsed.quote, 'say "hi" // not a comment');
});

test('workspace settings are read from .vscode/settings.json', async () => {
  const root = tempDir();
  write(root, '.vscode/settings.json', '{ // note\n "pixelwhy.routes": ["/x"], "editor.tabSize": 2, }');
  assert.deepEqual(await readWorkspaceSettings(root), { routes: ['/x'] });
  assert.deepEqual(await readWorkspaceSettings(tempDir()), {});
});

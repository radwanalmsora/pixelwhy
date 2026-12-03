import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { resolveCommit } from '../../src/core/git';
import { ShadowWorkspace, findPackageDirs } from '../../src/core/shadow';
import { initRepo, tempDir, write } from '../helpers';

test('refs that look like options are refused', async () => {
  const root = initRepo({ 'a.txt': 'a\n' });
  await assert.rejects(resolveCommit(root, 'nope'), /Could not resolve/);
  await assert.rejects(resolveCommit(root, '--upload-pack=x'), /Could not resolve/);
});

test('workspace packages in node_modules point to the base version inside the shadow copy', async () => {
  const root = initRepo({ 'package.json': '{}\n', 'packages/ui/package.json': '{"name":"ui"}\n', 'packages/ui/index.js': 'base\n' });
  mkdirSync(path.join(root, 'node_modules', 'left-pad'), { recursive: true });
  writeFileSync(path.join(root, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1;\n');
  mkdirSync(path.join(root, 'node_modules', '.vite'), { recursive: true });
  mkdirSync(path.join(root, 'node_modules', '@scope'), { recursive: true });
  symlinkSync(path.join(root, 'packages', 'ui'), path.join(root, 'node_modules', '@scope', 'ui'), 'dir');
  writeFileSync(path.join(root, 'packages', 'ui', 'index.js'), 'working copy\n');

  const shadow = await ShadowWorkspace.create(root, await resolveCommit(root, 'HEAD'), 'link-test');
  try {
    await shadow.linkDependencies(['']);
    const modules = path.join(shadow.root, 'node_modules');
    assert.ok(lstatSync(path.join(modules, 'left-pad')).isSymbolicLink());
    assert.equal(existsSync(path.join(modules, '.vite')), false, 'build caches are not shared');
    assert.equal(readFileSync(path.join(modules, '@scope', 'ui', 'index.js'), 'utf8'), 'base\n');
  } finally {
    await shadow.dispose();
  }
  assert.equal(readFileSync(path.join(root, 'packages', 'ui', 'index.js'), 'utf8'), 'working copy\n');
  assert.equal(readFileSync(path.join(root, 'node_modules', 'left-pad', 'index.js'), 'utf8'), 'module.exports = 1;\n');
});

test('package folders are found without descending into dependencies', async () => {
  const root = tempDir();
  write(root, 'package.json', '{}');
  write(root, 'apps/web/package.json', '{}');
  write(root, 'node_modules/dep/package.json', '{}');
  write(root, '.hidden/package.json', '{}');
  assert.deepEqual((await findPackageDirs(root)).sort(), ['', 'apps/web']);
});

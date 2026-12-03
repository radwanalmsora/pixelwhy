import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { collectChanges, type ChangeUnit } from '../../src/core/changes';
import { listChanges, resolveCommit } from '../../src/core/git';
import { safeRemove, ShadowWorkspace } from '../../src/core/shadow';
import { initRepo, tempDir, write } from '../helpers';

test('the shadow copy starts as the base commit and applies chosen edits only', async () => {
  const base = 'a{color:red}\n\nb{color:red}\n\nc{color:red}\n';
  const root = initRepo({ 'styles.css': base, 'page.html': '<p>hi</p>\n' });
  write(root, 'styles.css', 'a{color:blue}\n\nb{color:red}\n\nc{color:green}\n');
  write(root, 'extra.css', 'x{}\n');
  const commit = await resolveCommit(root, 'HEAD');
  const shadow = await ShadowWorkspace.create(root, commit, 'test-session');
  try {
    assert.equal(readFileSync(path.join(shadow.root, 'styles.css'), 'utf8'), base);
    const { changes } = await collectChanges(root, shadow.root, commit, await listChanges(root, commit));
    const units = changes.flatMap((c) => c.units);
    const css = units.filter((u) => u.file === 'styles.css');
    assert.equal(css.length, 2);

    await shadow.apply(changes, [css[1] as ChangeUnit]);
    assert.equal(readFileSync(path.join(shadow.root, 'styles.css'), 'utf8'), 'a{color:red}\n\nb{color:red}\n\nc{color:green}\n');
    assert.equal(existsSync(path.join(shadow.root, 'extra.css')), false);

    await shadow.apply(changes, units);
    assert.equal(readFileSync(path.join(shadow.root, 'styles.css'), 'utf8'), 'a{color:blue}\n\nb{color:red}\n\nc{color:green}\n');
    assert.equal(readFileSync(path.join(shadow.root, 'extra.css'), 'utf8'), 'x{}\n');

    await shadow.apply(changes, []);
    assert.equal(readFileSync(path.join(shadow.root, 'styles.css'), 'utf8'), base);
    assert.equal(existsSync(path.join(shadow.root, 'extra.css')), false);
    assert.equal(readFileSync(path.join(root, 'styles.css'), 'utf8'), 'a{color:blue}\n\nb{color:red}\n\nc{color:green}\n', 'the real file is untouched');
  } finally {
    await shadow.dispose();
  }
  assert.equal(existsSync(shadow.root), false);
});

test('linked dependencies are shared but removing the shadow never deletes them', async () => {
  const root = initRepo({ 'package.json': '{}\n', 'index.html': 'x\n', 'packages/ui/index.js': 'export {}\n' });
  write(root, 'node_modules/left-pad/index.js', 'module.exports = 1\n');
  write(root, 'node_modules/@scope/lib/index.js', 'module.exports = 2\n');
  write(root, 'node_modules/.vite/deps/cache.js', 'cache\n');
  symlinkSync(path.join(root, 'packages', 'ui'), path.join(root, 'node_modules', '@scope', 'ui'), 'dir');
  const shadow = await ShadowWorkspace.create(root, await resolveCommit(root, 'HEAD'), 'link-session');
  await shadow.linkDependencies(['']);
  const modules = path.join(shadow.root, 'node_modules');
  assert.equal(readFileSync(path.join(modules, 'left-pad', 'index.js'), 'utf8'), 'module.exports = 1\n');
  assert.equal(readFileSync(path.join(modules, '@scope', 'lib', 'index.js'), 'utf8'), 'module.exports = 2\n');
  assert.equal(existsSync(path.join(modules, '.vite')), false, 'build caches are not shared');
  assert.equal(readlinkSync(path.join(modules, '@scope', 'ui')), path.join(shadow.root, 'packages', 'ui'), 'workspace packages point into the shadow copy');

  await shadow.dispose();
  assert.equal(readFileSync(path.join(root, 'node_modules', 'left-pad', 'index.js'), 'utf8'), 'module.exports = 1\n');
  assert.equal(readFileSync(path.join(root, 'packages', 'ui', 'index.js'), 'utf8'), 'export {}\n');
});

test('safeRemove unlinks symbolic links instead of following them', async () => {
  const outside = tempDir();
  write(outside, 'precious.txt', 'keep me');
  const folder = tempDir();
  mkdirSync(path.join(folder, 'inner'));
  symlinkSync(outside, path.join(folder, 'inner', 'link'), 'dir');
  await safeRemove(folder);
  assert.equal(existsSync(folder), false);
  assert.equal(readFileSync(path.join(outside, 'precious.txt'), 'utf8'), 'keep me');
  assert.equal(lstatSync(outside).isDirectory(), true);
});

test('the shadow copy refuses to write through a link that leaves it', async () => {
  const root = initRepo({ 'a.txt': 'a\n', 'out/placeholder.txt': 'p\n' });
  const outside = tempDir();
  write(root, 'a.txt', 'changed\n');
  write(root, 'out/new.txt', 'sneaky\n');
  const commit = await resolveCommit(root, 'HEAD');
  const shadow = await ShadowWorkspace.create(root, commit, 'escape-session');
  try {
    const { changes } = await collectChanges(root, shadow.root, commit, await listChanges(root, commit));
    // Replace a folder of the shadow copy with a link that points outside of it.
    await safeRemove(path.join(shadow.root, 'out'));
    symlinkSync(outside, path.join(shadow.root, 'out'), 'dir');
    await assert.rejects(shadow.apply(changes, changes.flatMap((c) => c.units)), /outside the shadow copy/);
    assert.equal(existsSync(path.join(outside, 'new.txt')), false);
  } finally {
    await shadow.dispose();
  }
});

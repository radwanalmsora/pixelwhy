import assert from 'node:assert/strict';
import { statSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { findRepoRoot, listChanges, materialize, resolveCommit } from '../../src/core/git';
import { git, initRepo, tempDir, write } from '../helpers';

test('listChanges reports modified, deleted, added and untracked files and skips ignored ones', async () => {
  const root = initRepo({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'keep.txt': 'k\n', '.gitignore': 'ignored.log\n', 'dir/[id].tsx': 'x\n' });
  write(root, 'a.txt', 'changed\n');
  rmSync(path.join(root, 'b.txt'));
  write(root, 'new.txt', 'n\n');
  write(root, 'ignored.log', 'nope\n');
  write(root, 'dir/[id].tsx', 'y\n');
  write(root, '.pixelwhy/work/x.txt', 'internal\n');
  const commit = await resolveCommit(root, 'HEAD');
  assert.deepEqual(await listChanges(root, commit), [
    { file: 'a.txt', status: 'modified' },
    { file: 'b.txt', status: 'deleted' },
    { file: 'dir/[id].tsx', status: 'modified' },
    { file: 'new.txt', status: 'added' },
  ]);
});

test('materialize writes the base commit elsewhere and leaves the index and working tree alone', async () => {
  const root = initRepo({ 'a.txt': 'old\n', 'src/b.css': 'b{}\n' });
  write(root, 'a.txt', 'new\n');
  git(root, 'add', 'a.txt');
  write(root, 'a.txt', 'newer\n');
  const index = path.join(root, '.git', 'index');
  const status = git(root, 'status', '--porcelain');
  const before = { index: readFileSync(index), mtime: statSync(index).mtimeMs, status };
  const target = path.join(tempDir(), 'copy');
  await materialize(root, await resolveCommit(root, 'HEAD'), target);
  assert.equal(readFileSync(path.join(target, 'a.txt'), 'utf8'), 'old\n');
  assert.equal(readFileSync(path.join(target, 'src/b.css'), 'utf8'), 'b{}\n');
  assert.equal(readFileSync(path.join(root, 'a.txt'), 'utf8'), 'newer\n');
  assert.deepEqual(readFileSync(index), before.index);
  assert.equal(statSync(index).mtimeMs, before.mtime);
  assert.equal(git(root, 'status', '--porcelain'), before.status);
});

test('findRepoRoot and resolveCommit explain problems clearly', async () => {
  const root = initRepo({ 'a.txt': 'a\n' });
  assert.equal(await findRepoRoot(path.join(root)), root);
  await assert.rejects(resolveCommit(root, 'does-not-exist'), /Could not resolve/);
  await assert.rejects(resolveCommit(root, '--output=/tmp/x'), /Could not resolve/);
  await assert.rejects(findRepoRoot(tempDir()), /not inside a Git repository/);
});

test('untracked files that are only ignored through .git/info/exclude are skipped', async () => {
  const root = initRepo({ 'a.txt': 'a\n' });
  writeFileSync(path.join(root, '.git', 'info', 'exclude'), 'secret.txt\n');
  write(root, 'secret.txt', 's\n');
  assert.equal(existsSync(path.join(root, 'secret.txt')), true);
  assert.deepEqual(await listChanges(root, await resolveCommit(root, 'HEAD')), []);
});

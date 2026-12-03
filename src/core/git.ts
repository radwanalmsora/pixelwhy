import { execFile } from 'node:child_process';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { toPosix } from './util';

export interface GitChange {
  file: string;
  status: 'added' | 'modified' | 'deleted';
}

/** Runs git without a shell. Inherited GIT_* overrides are removed so commands target `cwd`. */
export function git(cwd: string, args: string[], extraEnv: Record<string, string> = {}): Promise<string> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  Object.assign(env, extraEnv);

  return new Promise((resolve, reject) => {
    execFile(
      'git',
      ['--no-optional-locks', ...args],
      { cwd, env, maxBuffer: 256 * 1024 * 1024, windowsHide: true, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (!error) {
          resolve(stdout);
        } else if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          reject(new Error('Git was not found. Install Git and make sure it is on your PATH.'));
        } else {
          reject(new Error(stderr.trim() || error.message));
        }
      },
    );
  });
}

export async function findRepoRoot(directory: string): Promise<string> {
  try {
    const out = await git(directory, ['rev-parse', '--show-toplevel']);
    return path.resolve(out.trim());
  } catch {
    throw new Error('This folder is not inside a Git repository. Run "git init" and commit your work first.');
  }
}

export async function resolveCommit(repoRoot: string, ref: string): Promise<string> {
  const failure = `Could not resolve "${ref}". Commit your work at least once, or change pixelwhy.baseRef.`;
  if (ref.startsWith('-')) throw new Error(failure);
  try {
    const out = await git(repoRoot, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    const commit = out.trim();
    if (!commit) throw new Error(failure);
    return commit;
  } catch {
    throw new Error(failure);
  }
}

/** All differences between `commit` and the working tree, including untracked files. */
export async function listChanges(repoRoot: string, commit: string): Promise<GitChange[]> {
  const [tracked, untracked] = await Promise.all([
    git(repoRoot, ['diff', '--name-status', '--no-renames', '--ignore-submodules', '-z', commit, '--']),
    git(repoRoot, ['ls-files', '--others', '--exclude-standard', '-z']),
  ]);

  const changes = new Map<string, GitChange['status']>();
  const tokens = tracked.split('\0');
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const code = tokens[i]![0];
    const file = tokens[i + 1]!;
    if (code === 'A') changes.set(file, 'added');
    else if (code === 'D') changes.set(file, 'deleted');
    else if (code === 'M' || code === 'T') changes.set(file, 'modified');
  }
  for (const file of untracked.split('\0')) {
    // Directories (nested repositories) end with a slash and are skipped.
    if (!file || file.endsWith('/')) continue;
    // Removed from the index but still on disk counts as modified.
    changes.set(file, changes.get(file) === 'deleted' ? 'modified' : 'added');
  }

  return [...changes]
    .filter(([file]) => !file.startsWith('.pixelwhy/'))
    .map(([file, status]) => ({ file, status }))
    .sort((a, b) => a.file.localeCompare(b.file));
}

/** Zero-context diff of one file, used for precise line ranges. */
export function diffFile(repoRoot: string, commit: string, file: string): Promise<string> {
  return git(repoRoot, [
    '-c',
    'core.quotepath=false',
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    '--inter-hunk-context=0',
    '-U0',
    commit,
    '--',
    `:(literal)${file}`,
  ]);
}

/**
 * Writes every file of `commit` into `destination` through a temporary index,
 * so the user's index and working tree are never touched.
 */
export async function materialize(repoRoot: string, commit: string, destination: string): Promise<void> {
  const index = path.join(os.tmpdir(), `pixelwhy-index-${process.pid}-${Date.now()}`);
  const env = { GIT_INDEX_FILE: index };
  const longPaths = process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : [];
  try {
    await git(repoRoot, ['read-tree', commit], env);
    await git(repoRoot, [...longPaths, 'checkout-index', '--all', '--force', `--prefix=${toPosix(destination)}/`], env);
  } finally {
    await rm(index, { force: true });
    await rm(`${index}.lock`, { force: true });
  }
}

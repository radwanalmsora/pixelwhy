/**
 * The shadow workspace is a disposable copy of the base commit inside
 * `.pixelwhy/work/`. PixelWhy runs your app there and applies edits to it,
 * so your working tree is only ever read.
 */
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  rmdir,
  stat,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { composeContent, type ChangeUnit, type FileChange } from './changes';
import { git, materialize } from './git';
import { exists, sha1 } from './util';

export const WORK_DIR = '.pixelwhy';

/** Build caches that must not be shared between your app and the shadow copy. */
const PRIVATE_MODULE_ENTRIES = new Set([
  '.cache',
  '.vite',
  '.vite-temp',
  '.turbo',
  '.parcel-cache',
  '.astro',
  '.nuxt',
  '.next',
  '.angular',
]);

const IGNORED_DIRS = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', 'target', 'vendor']);

export class ShadowWorkspace {
  private readonly written = new Map<string, string>();

  private constructor(
    readonly root: string,
    private readonly repoRoot: string,
  ) {}

  static async create(repoRoot: string, commit: string, id: string): Promise<ShadowWorkspace> {
    const base = path.join(repoRoot, WORK_DIR);
    const work = path.join(base, 'work');
    await mkdir(work, { recursive: true });
    // Ignores the whole folder without editing the project's .gitignore.
    await writeFile(path.join(base, '.gitignore'), '*\n');
    await removeStaleSessions(work);

    const root = path.join(work, id);
    await safeRemove(root);
    await mkdir(root, { recursive: true });
    await writeFile(`${root}.pid`, String(process.pid));
    await materialize(repoRoot, commit, root);
    // A repository boundary keeps the folder's own ignore rules from hiding files from build tools.
    await git(root, ['init', '--quiet']);
    return new ShadowWorkspace(await realpath(root), repoRoot);
  }

  /** Links installed packages instead of reinstalling them. Internal workspace packages point into the shadow. */
  async linkDependencies(packageDirs: readonly string[]): Promise<number> {
    const repoReal = await realpath(this.repoRoot);
    let linked = 0;
    for (const dir of packageDirs) {
      const source = path.join(this.repoRoot, dir, 'node_modules');
      if (!(await exists(source))) continue;
      const destination = path.join(this.root, dir, 'node_modules');
      await mkdir(destination, { recursive: true });
      linked += await this.linkEntries(source, destination, repoReal);
    }
    return linked;
  }

  private async linkEntries(source: string, destination: string, repoReal: string): Promise<number> {
    let count = 0;
    for (const name of await readdir(source)) {
      if (PRIVATE_MODULE_ENTRIES.has(name)) continue;
      const from = path.join(source, name);
      const to = path.join(destination, name);
      if (await lstat(to).catch(() => null)) continue;
      const info = await lstat(from);
      if (name.startsWith('@') && info.isDirectory()) {
        await mkdir(to, { recursive: true });
        count += await this.linkEntries(from, to, repoReal);
        continue;
      }
      const real = await realpath(from).catch(() => null);
      if (!real) continue;
      const relative = path.relative(repoReal, real);
      const internalPackage =
        relative !== '' &&
        !relative.startsWith('..') &&
        !path.isAbsolute(relative) &&
        !relative.split(path.sep).some((part) => part === 'node_modules' || part === WORK_DIR);
      const target = internalPackage ? path.join(this.root, relative) : from;
      if ((await stat(real)).isDirectory()) {
        await symlink(target, to, process.platform === 'win32' ? 'junction' : 'dir');
      } else {
        await copyFile(real, to);
      }
      count++;
    }
    return count;
  }

  /** Copies untracked files the app needs, such as .env files. */
  async copyExtras(directories: readonly string[], files: readonly string[]): Promise<void> {
    for (const directory of new Set(directories)) {
      for (const file of files) {
        const relative = path.normalize(path.join(directory, file));
        if (path.isAbsolute(file) || relative.startsWith('..')) continue;
        const source = path.join(this.repoRoot, relative);
        const destination = path.join(this.root, relative);
        const info = await stat(source).catch(() => null);
        if (info?.isFile() && !(await exists(destination))) {
          await mkdir(path.dirname(destination), { recursive: true });
          await copyFile(source, destination);
        }
      }
    }
  }

  /** Makes the shadow copy equal to base + `selected`. Returns the number of files rewritten. */
  async apply(changes: readonly FileChange[], selected: readonly ChangeUnit[]): Promise<number> {
    const byFile = new Map<string, ChangeUnit[]>();
    for (const unit of selected) byFile.set(unit.file, [...(byFile.get(unit.file) ?? []), unit]);

    // Deletions first, so case-only renames work on case-insensitive file systems.
    const plan = changes
      .map((change) => ({ file: change.file, content: composeContent(change, byFile.get(change.file) ?? []) }))
      .sort((a, b) => Number(a.content !== null) - Number(b.content !== null));

    let writes = 0;
    for (const { file, content } of plan) {
      const key = content === null ? 'absent' : sha1(content);
      if (!this.written.has(file)) this.written.set(file, await this.currentKey(file));
      if (this.written.get(file) === key) continue;
      const target = await this.safeTarget(file);
      if (content === null) {
        await rm(target, { force: true });
      } else {
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, content);
      }
      this.written.set(file, key);
      writes++;
    }
    return writes;
  }

  /** Resolves a file inside the shadow copy and refuses anything that would write outside of it. */
  private async safeTarget(file: string): Promise<string> {
    const target = path.resolve(this.root, file);
    const outside = () => new Error(`Refusing to write outside the shadow copy: ${file}`);
    if (!target.startsWith(this.root + path.sep)) throw outside();
    let parent = path.dirname(target);
    while (!(await exists(parent))) parent = path.dirname(parent);
    const realParent = await realpath(parent);
    if (realParent !== this.root && !realParent.startsWith(this.root + path.sep)) throw outside();
    const info = await lstat(target).catch(() => null);
    if (info?.isSymbolicLink()) await unlink(target);
    return target;
  }

  private async currentKey(file: string): Promise<string> {
    try {
      return sha1(await readFile(path.join(this.root, file)));
    } catch {
      return 'absent';
    }
  }

  async dispose(): Promise<void> {
    await safeRemove(this.root);
    await rm(`${this.root}.pid`, { force: true });
  }
}

/**
 * Deletes a tree without ever following symbolic links or Windows junctions,
 * so linked node_modules folders are never touched.
 */
export async function safeRemove(target: string): Promise<void> {
  const info = await lstat(target).catch(() => null);
  if (!info) return;
  if (info.isSymbolicLink()) {
    await unlink(target).catch(() => rmdir(target));
    return;
  }
  if (!info.isDirectory()) {
    await rm(target, { force: true });
    return;
  }
  for (const entry of await readdir(target)) await safeRemove(path.join(target, entry));
  await rmdir(target).catch(() => rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Removes shadow copies left behind by sessions whose process no longer exists. */
async function removeStaleSessions(work: string): Promise<void> {
  for (const entry of await readdir(work, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const directory = path.join(work, entry.name);
    const pid = Number(await readFile(`${directory}.pid`, 'utf8').catch(() => ''));
    if (pid && isRunning(pid)) continue;
    await safeRemove(directory).catch(() => undefined);
    await rm(`${directory}.pid`, { force: true });
  }
}

/** Folders that contain a package.json (the root is always included). */
export async function findPackageDirs(repoRoot: string, maxDepth = 4): Promise<string[]> {
  const found = [''];
  const queue = [{ dir: '', depth: 0 }];
  while (queue.length && found.length < 200) {
    const { dir, depth } = queue.shift()!;
    const entries = await readdir(path.join(repoRoot, dir), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || IGNORED_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
      const relative = dir ? `${dir}/${entry.name}` : entry.name;
      if (await exists(path.join(repoRoot, relative, 'package.json'))) found.push(relative);
      if (depth + 1 < maxDepth) queue.push({ dir: relative, depth: depth + 1 });
    }
  }
  return found;
}

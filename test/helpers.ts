import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Image } from '../src/core/png';

const cleanups: string[] = [];

export function tempDir(prefix = 'pixelwhy-test-'): string {
  const directory = realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix)));
  cleanups.push(directory);
  return directory;
}

process.on('exit', () => {
  for (const directory of cleanups) rmSync(directory, { recursive: true, force: true });
});

export function run(command: string, args: string[], cwd: string): string {
  return execFileSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_SYSTEM: os.devNull },
  });
}

export const git = (cwd: string, ...args: string[]) =>
  run('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], cwd);

export function write(root: string, file: string, content: string | Buffer): void {
  const target = path.join(root, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
}

/** Creates a repository with one commit containing `files`. */
export function initRepo(files: Record<string, string | Buffer>): string {
  const root = tempDir();
  git(root, 'init', '-q', '-b', 'main');
  for (const [file, content] of Object.entries(files)) write(root, file, content);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'initial');
  return root;
}

export function copyDemoSite(): string {
  const root = tempDir();
  // Tests run from the package root (npm test).
  cpSync(path.resolve('examples', 'demo-site'), root, { recursive: true });
  rmSync(path.join(root, 'README.md'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'initial');
  return root;
}

export function solid(width: number, height: number, rgba: [number, number, number, number] = [255, 255, 255, 255]): Image {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
  return { width, height, data };
}

export function paint(image: Image, x: number, y: number, width: number, height: number, rgba: [number, number, number, number]): void {
  for (let row = y; row < y + height; row++) {
    for (let col = x; col < x + width; col++) image.data.set(rgba, (row * image.width + col) * 4);
  }
}

/** Small deterministic random numbers (mulberry32). */
export function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

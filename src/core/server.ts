import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import type { Logger } from './types';
import { errorMessage, exists, sleep, stripAnsi, throwIfAborted, toPosix } from './util';

export type Framework =
  | 'static'
  | 'vite'
  | 'next'
  | 'astro'
  | 'nuxt'
  | 'remix'
  | 'react-router'
  | 'cra'
  | 'angular'
  | 'script'
  | 'custom';

export interface AppInfo {
  /** Repository-relative app folder ('' for the root). */
  directory: string;
  framework: Framework;
  nextMajor?: number;
}

export interface DevServer {
  url: string;
  logTail(): string;
  hasExited(): boolean;
  stop(): Promise<void>;
}

interface PackageJson {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

const COMMON_APP_DIRS = [
  'apps/web',
  'apps/frontend',
  'apps/client',
  'packages/web',
  'packages/app',
  'frontend',
  'web',
  'client',
  'app',
  'site',
  'website',
];

export function frameworkFromDependencies(deps: Record<string, string>): Framework | undefined {
  if (deps.next) return 'next';
  if (deps.nuxt) return 'nuxt';
  if (deps.astro) return 'astro';
  if (deps['@remix-run/dev']) return 'remix';
  if (deps['@react-router/dev']) return 'react-router';
  if (deps.vite || deps['@sveltejs/kit']) return 'vite';
  if (deps['react-scripts']) return 'cra';
  if (deps['@angular/cli']) return 'angular';
  return undefined;
}

async function readPackage(directory: string): Promise<PackageJson | undefined> {
  try {
    return JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8')) as PackageJson;
  } catch {
    return undefined;
  }
}

async function candidateDirs(repoRoot: string): Promise<string[]> {
  const candidates = [''];
  for (const dir of COMMON_APP_DIRS) if (await exists(path.join(repoRoot, dir))) candidates.push(dir);
  for (const parent of ['apps', 'packages']) {
    const entries = await readdir(path.join(repoRoot, parent), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) if (entry.isDirectory()) candidates.push(`${parent}/${entry.name}`);
  }
  return [...new Set(candidates)];
}

async function nextMajorVersion(repoRoot: string, directory: string): Promise<number | undefined> {
  let current = path.join(repoRoot, directory);
  for (;;) {
    const manifest = path.join(current, 'node_modules', 'next', 'package.json');
    if (await exists(manifest)) {
      const { version } = JSON.parse(await readFile(manifest, 'utf8')) as { version: string };
      return Number.parseInt(version, 10);
    }
    const parent = path.dirname(current);
    if (current === repoRoot || parent === current) return undefined;
    current = parent;
  }
}

export async function detectApp(repoRoot: string, appDirectory: string, startCommand: string): Promise<AppInfo> {
  const preferred = toPosix(appDirectory).replace(/^\.?\/+|\/+$/g, '').replace(/^\.$/, '');
  if (preferred && !(await exists(path.join(repoRoot, preferred)))) {
    throw new Error(`pixelwhy.appDirectory "${preferred}" does not exist.`);
  }
  if (startCommand) return { directory: preferred, framework: 'custom' };

  const candidates = preferred ? [preferred] : await candidateDirs(repoRoot);
  for (const directory of candidates) {
    const pkg = await readPackage(path.join(repoRoot, directory));
    const framework = pkg && frameworkFromDependencies({ ...pkg.dependencies, ...pkg.devDependencies });
    if (framework) {
      const nextMajor = framework === 'next' ? await nextMajorVersion(repoRoot, directory) : undefined;
      return { directory, framework, nextMajor };
    }
  }

  const first = candidates[0]!;
  const firstPackage = await readPackage(path.join(repoRoot, first));
  if (!firstPackage?.scripts?.dev && (await exists(path.join(repoRoot, first, 'index.html')))) {
    return { directory: first, framework: 'static' };
  }
  for (const directory of candidates) {
    if ((await readPackage(path.join(repoRoot, directory)))?.scripts?.dev) return { directory, framework: 'script' };
  }
  const staticDirs = preferred ? [preferred] : [...candidates, 'public', 'docs', 'src'];
  for (const directory of staticDirs) {
    if (await exists(path.join(repoRoot, directory, 'index.html'))) return { directory, framework: 'static' };
  }
  throw new Error('No web app was found. Set "pixelwhy.appDirectory" or "pixelwhy.startCommand".');
}

export function startCommandFor(app: AppInfo, port: number, customCommand = ''): string {
  const host = '127.0.0.1';
  const npx = 'npx --no-install';
  switch (app.framework) {
    case 'vite':
      return `${npx} vite --port ${port} --strictPort --host ${host}`;
    case 'next':
      // Turbopack rejects linked dependencies outside its root, so Next 16+ runs with webpack.
      return `${npx} next dev -p ${port} -H ${host}${(app.nextMajor ?? 0) >= 16 ? ' --webpack' : ''}`;
    case 'astro':
      return `${npx} astro dev --port ${port} --host ${host}`;
    case 'nuxt':
      return `${npx} nuxt dev --port ${port} --host ${host}`;
    case 'remix':
      return `${npx} remix vite:dev --port ${port} --host ${host}`;
    case 'react-router':
      return `${npx} react-router dev --port ${port} --host ${host}`;
    case 'cra':
      return `${npx} react-scripts start`;
    case 'angular':
      return `${npx} ng serve --port ${port} --host ${host}`;
    case 'script':
      return 'npm run dev';
    case 'custom':
      return customCommand.replaceAll('{port}', String(port));
    case 'static':
      return '';
  }
}

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

function canConnect(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const finish = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(500, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

async function reachableUrl(port: number): Promise<string | undefined> {
  if (await canConnect('127.0.0.1', port)) return `http://127.0.0.1:${port}/`;
  if (await canConnect('::1', port)) return `http://localhost:${port}/`;
  return undefined;
}

export async function killTree(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    if (child.exitCode !== null) return;
    await new Promise<void>((resolve) => execFile('taskkill', ['/pid', String(pid), '/T', '/F'], () => resolve()));
    return;
  }
  const signal = (name: NodeJS.Signals) => {
    try {
      process.kill(-pid, name);
    } catch {
      // The process group has already exited.
    }
  };
  const exited = new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    else child.once('exit', () => resolve());
  });
  signal('SIGTERM');
  await Promise.race([exited, sleep(3000)]);
  signal('SIGKILL');
}

export interface StartOptions {
  app: AppInfo;
  cwd: string;
  command?: string;
  timeoutMs: number;
  logger: Logger;
  signal?: AbortSignal;
}

const PRINTED_URL = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})/;

export async function startDevServer(options: StartOptions): Promise<DevServer> {
  const { app, cwd, logger, signal } = options;
  const port = await freePort();
  const command = startCommandFor(app, port, options.command);
  logger.info(`Starting dev server: ${command} (in ${cwd})`);

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    BROWSER: 'none',
    FORCE_COLOR: '0',
    NEXT_TELEMETRY_DISABLED: '1',
    ASTRO_TELEMETRY_DISABLED: '1',
    NUXT_TELEMETRY_DISABLED: '1',
    NG_CLI_ANALYTICS: 'false',
  };
  delete env.ELECTRON_RUN_AS_NODE;

  const child = spawn(command, {
    cwd,
    env,
    shell: true,
    detached: process.platform !== 'win32',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const log: string[] = [];
  let printedPort: number | undefined;
  let exited = false;
  const onOutput = (chunk: Buffer) => {
    const text = stripAnsi(chunk.toString('utf8'));
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      log.push(line);
      if (log.length > 200) log.shift();
    }
    const match = PRINTED_URL.exec(text);
    if (match) printedPort = Number(match[1]);
  };
  child.stdout?.on('data', onOutput);
  child.stderr?.on('data', onOutput);
  child.once('exit', () => {
    exited = true;
  });
  child.once('error', (error) => {
    exited = true;
    log.push(errorMessage(error));
  });

  const server: DevServer = {
    url: '',
    logTail: () => log.slice(-30).join('\n'),
    hasExited: () => exited,
    stop: () => killTree(child),
  };

  // Custom commands may ignore PORT, so the address they print is preferred.
  const flexible = app.framework === 'custom' || app.framework === 'script';
  const deadline = Date.now() + options.timeoutMs;
  try {
    while (Date.now() < deadline) {
      throwIfAborted(signal);
      if (exited) throw new Error(`The dev server stopped before it was ready.\n${server.logTail()}`);
      const url = await reachableUrl(flexible && printedPort ? printedPort : port);
      if (url) {
        logger.info(`Dev server ready at ${url}`);
        return { ...server, url };
      }
      await sleep(250, signal);
    }
    throw new Error(
      `The dev server did not answer within ${Math.round(options.timeoutMs / 1000)} seconds.\n${server.logTail()}`,
    );
  } catch (error) {
    await server.stop();
    throw error;
  }
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
  '.wasm': 'application/wasm',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

async function serveFile(root: string, request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
  const reply = (status: number, headers: http.OutgoingHttpHeaders = {}) => {
    response.writeHead(status, headers);
    response.end();
  };
  const url = new URL(request.url ?? '/', 'http://localhost');
  const pathname = decodeURIComponent(url.pathname);
  // Hidden files (such as copied .env files) are never served.
  if (pathname.split('/').some((part) => part.startsWith('.') && part !== '.well-known')) return reply(404);

  let file = path.join(root, path.posix.normalize(pathname));
  if (file !== root && !file.startsWith(root + path.sep)) return reply(403);
  let info = await stat(file).catch(() => null);
  if (info?.isDirectory()) {
    if (!url.pathname.endsWith('/')) return reply(301, { Location: `${url.pathname}/${url.search}` });
    file = path.join(file, 'index.html');
    info = await stat(file).catch(() => null);
  }
  if (!info && !path.extname(file)) {
    file = `${file}.html`;
    info = await stat(file).catch(() => null);
  }
  if (!info?.isFile()) return reply(404);

  const type = MIME_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
  response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  createReadStream(file).pipe(response);
}

/** Minimal local server for plain HTML projects. */
export async function startStaticServer(directory: string): Promise<DevServer> {
  const root = path.resolve(directory);
  const server = http.createServer((request, response) => {
    serveFile(root, request, response).catch(() => {
      response.writeHead(500);
      response.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as net.AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/`,
    logTail: () => '',
    hasExited: () => !server.listening,
    stop: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

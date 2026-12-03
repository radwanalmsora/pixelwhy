import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ColorScheme, PixelWhyConfig, Viewport } from './types';

export const DEFAULT_CONFIG: Readonly<PixelWhyConfig> = {
  baseRef: 'HEAD',
  appDirectory: '',
  startCommand: '',
  routes: ['/'],
  discoverRoutes: true,
  maxRoutes: 6,
  viewports: [
    { name: 'Desktop', width: 1280, height: 800 },
    { name: 'Mobile', width: 390, height: 844 },
  ],
  colorSchemes: ['light'],
  fullPage: true,
  maxPageHeight: 6000,
  threshold: 0.03,
  minRegionPixels: 8,
  maskSelectors: [],
  waitForSelector: '',
  freezeTime: true,
  storageState: '',
  settleDelayMs: 800,
  serverTimeoutSeconds: 90,
  browser: 'auto',
  browserExecutablePath: '',
  copyFiles: ['.env', '.env.local', '.env.development', '.env.development.local'],
  exclude: [
    '**/*.test.*',
    '**/*.spec.*',
    '**/__tests__/**',
    '**/README.md',
    '**/CHANGELOG.md',
    '**/package-lock.json',
    '**/pnpm-lock.yaml',
    '**/yarn.lock',
    '**/bun.lock',
    '**/bun.lockb',
    '.github/**',
    '.vscode/**',
  ],
  maxAttributionRuns: 80,
};

type RawSettings = Record<string, unknown>;

/** Turns user settings of unknown shape into a safe, complete configuration. */
export function normalizeConfig(raw: RawSettings = {}): PixelWhyConfig {
  const defaults = DEFAULT_CONFIG;
  const text = (key: keyof PixelWhyConfig): string => {
    const value = raw[key];
    return typeof value === 'string' ? value.trim() : (defaults[key] as string);
  };
  const flag = (key: keyof PixelWhyConfig): boolean => {
    const value = raw[key];
    return typeof value === 'boolean' ? value : (defaults[key] as boolean);
  };
  const num = (key: keyof PixelWhyConfig, min: number, max: number): number => {
    const value = raw[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) return defaults[key] as number;
    return Math.min(max, Math.max(min, value));
  };
  const list = (key: keyof PixelWhyConfig): string[] => {
    const value = raw[key];
    if (!Array.isArray(value)) return [...(defaults[key] as string[])];
    return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '');
  };

  const routes = list('routes').map((route) => (route.startsWith('/') ? route : `/${route}`));
  const colorSchemes = list('colorSchemes').filter((s): s is ColorScheme => s === 'light' || s === 'dark');
  const browser = text('browser');

  return {
    baseRef: text('baseRef') || defaults.baseRef,
    appDirectory: text('appDirectory'),
    startCommand: text('startCommand'),
    routes: routes.length ? routes : [...defaults.routes],
    discoverRoutes: flag('discoverRoutes'),
    maxRoutes: Math.round(num('maxRoutes', 1, 50)),
    viewports: parseViewports(raw.viewports),
    colorSchemes: colorSchemes.length ? [...new Set(colorSchemes)] : ['light'],
    fullPage: flag('fullPage'),
    maxPageHeight: Math.round(num('maxPageHeight', 600, 20000)),
    threshold: num('threshold', 0, 1),
    minRegionPixels: Math.round(num('minRegionPixels', 1, 100000)),
    maskSelectors: list('maskSelectors'),
    waitForSelector: text('waitForSelector'),
    freezeTime: flag('freezeTime'),
    storageState: text('storageState'),
    settleDelayMs: Math.round(num('settleDelayMs', 0, 30000)),
    serverTimeoutSeconds: num('serverTimeoutSeconds', 5, 600),
    browser: browser === 'chrome' || browser === 'msedge' || browser === 'chromium' ? browser : 'auto',
    browserExecutablePath: text('browserExecutablePath'),
    copyFiles: list('copyFiles'),
    exclude: list('exclude'),
    maxAttributionRuns: Math.round(num('maxAttributionRuns', 5, 500)),
  };
}

function parseViewports(value: unknown): Viewport[] {
  const fallback = DEFAULT_CONFIG.viewports.map((v) => ({ ...v }));
  if (!Array.isArray(value)) return fallback;
  const parsed: Viewport[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const { name, width, height } = item as Partial<Viewport>;
    const valid = (n: unknown): n is number => typeof n === 'number' && n >= 200 && n <= 4000;
    if (typeof name === 'string' && name.trim() && valid(width) && valid(height)) {
      parsed.push({ name: name.trim(), width: Math.round(width), height: Math.round(height) });
    }
  }
  return parsed.length ? parsed : fallback;
}

/** Reads `pixelwhy.*` keys from a project's .vscode/settings.json (comments allowed). */
export async function readWorkspaceSettings(directory: string): Promise<RawSettings> {
  try {
    const content = await readFile(path.join(directory, '.vscode', 'settings.json'), 'utf8');
    const parsed = JSON.parse(stripJsonc(content)) as RawSettings;
    const settings: RawSettings = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (key.startsWith('pixelwhy.')) settings[key.slice('pixelwhy.'.length)] = value;
    }
    return settings;
  } catch {
    return {};
  }
}

/** Removes comments and trailing commas without touching string contents. */
export function stripJsonc(source: string): string {
  let withoutComments = '';
  let inString = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i]!;
    if (inString) {
      withoutComments += char;
      if (char === '\\') withoutComments += source[++i] ?? '';
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
      withoutComments += char;
    } else if (char === '/' && source[i + 1] === '/') {
      while (i + 1 < source.length && source[i + 1] !== '\n') i++;
    } else if (char === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? source.length : end + 1;
    } else {
      withoutComments += char;
    }
  }

  let out = '';
  inString = false;
  for (let i = 0; i < withoutComments.length; i++) {
    const char = withoutComments[i]!;
    if (inString) {
      out += char;
      if (char === '\\') out += withoutComments[++i] ?? '';
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    if (char === ',') {
      let next = i + 1;
      while (next < withoutComments.length && /\s/.test(withoutComments[next]!)) next++;
      if (withoutComments[next] === '}' || withoutComments[next] === ']') continue;
    }
    out += char;
  }
  return out;
}

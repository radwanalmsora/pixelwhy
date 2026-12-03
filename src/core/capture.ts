/**
 * Takes one stable screenshot. Every capture uses a fresh browser context with
 * a fixed clock, seeded randomness, no animations and no service workers, so the
 * same code renders the same pixels.
 */
import type { Browser, Page } from 'playwright-core';
import { decodePng, type Image } from './png';
import type { ColorScheme, PixelWhyConfig, Viewport } from './types';
import { errorMessage, throwIfAborted } from './util';

export interface CaptureTarget {
  route: string;
  viewport: Viewport;
  colorScheme: ColorScheme;
}

export interface Capture {
  png: Buffer;
  image: Image;
  /** Why the page could not be rendered correctly, if it could not. */
  broken: string | null;
  errors: string[];
  links: string[];
  warnings: string[];
}

export interface CaptureOptions {
  collectLinks?: boolean;
  signal?: AbortSignal;
  storageState?: string;
}

const FIXED_TIME = new Date('2026-01-15T12:00:00Z');

const SEEDED_RANDOM = `(() => {
  let seed = 0x2545f491;
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
})();`;

/** Removes motion and developer toolbars that would show up as false changes. */
const STILL_CSS = `
*, *::before, *::after { transition: none !important; caret-color: transparent !important; scroll-behavior: auto !important; }
nextjs-portal, astro-dev-toolbar, #nuxt-devtools-container, #vue-devtools-anchor, .tsqd-open-btn-container { display: none !important; }
`;

function detectOverlay(): string | null {
  if (document.querySelector('vite-error-overlay')) return 'Vite reported a build error.';
  const portal = document.querySelector('nextjs-portal');
  if (portal?.shadowRoot?.querySelector('[data-nextjs-dialog], [data-nextjs-dialog-overlay]')) {
    return 'Next.js reported an error.';
  }
  if (document.querySelector('#webpack-dev-server-client-overlay')) return 'The dev server reported a build error.';
  return null;
}

/** Waits for fonts and images, and scrolls once so lazy content is loaded. */
async function settlePage(maxHeight: number): Promise<void> {
  const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  await document.fonts.ready;
  const step = Math.max(200, window.innerHeight);
  const height = Math.min(document.documentElement.scrollHeight, maxHeight);
  for (let y = step; y < height; y += step) {
    window.scrollTo(0, y);
    await frame();
  }
  window.scrollTo(0, 0);
  const pending = Array.from(document.images).filter((image) => !image.complete);
  await Promise.race([
    Promise.all(
      pending.map(
        (image) =>
          new Promise<void>((resolve) => {
            image.addEventListener('load', () => resolve(), { once: true });
            image.addEventListener('error', () => resolve(), { once: true });
          }),
      ),
    ),
    new Promise<void>((resolve) => setTimeout(resolve, 3000)),
  ]);
  await frame();
  await frame();
}

function isBlank(): boolean {
  const body = document.body;
  return !body || (body.innerText.trim() === '' && !body.querySelector('img,svg,canvas,video,iframe,input,button'));
}

async function screenshot(page: Page, viewport: Viewport, config: PixelWhyConfig): Promise<Buffer> {
  const options = {
    animations: 'disabled' as const,
    caret: 'hide' as const,
    scale: 'css' as const,
    mask: config.maskSelectors.map((selector) => page.locator(selector)),
    maskColor: '#8a8f98',
    timeout: 30_000,
  };
  if (!config.fullPage) return page.screenshot(options);
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  if (height <= config.maxPageHeight) return page.screenshot({ ...options, fullPage: true });
  const clip = { x: 0, y: 0, width: viewport.width, height: config.maxPageHeight };
  return page.screenshot({ ...options, fullPage: true, clip });
}

export async function capturePage(
  browser: Browser,
  baseUrl: string,
  target: CaptureTarget,
  config: PixelWhyConfig,
  options: CaptureOptions = {},
): Promise<Capture> {
  throwIfAborted(options.signal);
  const context = await browser.newContext({
    viewport: { width: target.viewport.width, height: target.viewport.height },
    deviceScaleFactor: 1,
    colorScheme: target.colorScheme,
    reducedMotion: 'reduce',
    locale: 'en-US',
    timezoneId: 'UTC',
    serviceWorkers: 'block',
    ignoreHTTPSErrors: true,
    storageState: options.storageState,
  });
  const errors: string[] = [];
  const warnings: string[] = [];
  try {
    if (config.freezeTime) await context.clock.setFixedTime(FIXED_TIME);
    await context.addInitScript(SEEDED_RANDOM);
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('dialog', (dialog) => void dialog.dismiss().catch(() => undefined));

    let broken: string | null = null;
    try {
      const url = new URL(target.route, baseUrl).href;
      const response = await page.goto(url, { waitUntil: 'load', timeout: 60_000 });
      const status = response?.status() ?? 200;
      if (status >= 500) broken = `The page answered with HTTP ${status}.`;
      else if (status >= 400) warnings.push(`The page answered with HTTP ${status}.`);
    } catch (error) {
      broken = `The page did not load: ${errorMessage(error).split('\n')[0]}`;
    }
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
    if (config.waitForSelector) {
      await page
        .waitForSelector(config.waitForSelector, { state: 'visible', timeout: 15_000 })
        .catch(() => warnings.push(`"${config.waitForSelector}" never became visible.`));
    }
    broken ??= await page.evaluate(detectOverlay).catch(() => null);
    await page.addStyleTag({ content: STILL_CSS }).catch(() => undefined);
    await page.evaluate(settlePage, config.maxPageHeight).catch(() => undefined);

    // Repeat until two consecutive screenshots match.
    let png = await screenshot(page, target.viewport, config);
    for (let attempt = 0; attempt < 4; attempt++) {
      await page.waitForTimeout(120);
      const next = await screenshot(page, target.viewport, config);
      const stable = next.equals(png);
      png = next;
      if (stable) break;
      throwIfAborted(options.signal);
    }

    if (!broken && errors.length && (await page.evaluate(isBlank).catch(() => false))) {
      broken = `The page crashed: ${errors[0]}`;
    }
    const links = options.collectLinks
      ? await page.$$eval('a[href]', (anchors) => anchors.map((a) => (a as HTMLAnchorElement).href)).catch(() => [])
      : [];
    return { png, image: decodePng(png), broken, errors, links, warnings };
  } finally {
    await context.close().catch(() => undefined);
  }
}

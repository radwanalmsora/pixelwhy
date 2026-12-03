import type { Browser, LaunchOptions } from 'playwright-core';
import type { PixelWhyConfig } from './types';
import { errorMessage } from './util';

type BrowserSettings = Pick<PixelWhyConfig, 'browser' | 'browserExecutablePath'>;

export function launchAttempts(settings: BrowserSettings): LaunchOptions[] {
  if (settings.browserExecutablePath) return [{ executablePath: settings.browserExecutablePath }];
  if (settings.browser === 'chromium') return [{}];
  if (settings.browser !== 'auto') return [{ channel: settings.browser }];
  return [{ channel: 'chrome' }, { channel: 'msedge' }, {}];
}

export async function launchBrowser(settings: BrowserSettings): Promise<Browser> {
  // Loaded lazily to keep editor startup fast.
  const { chromium } = await import('playwright-core');
  const failures: string[] = [];
  for (const options of launchAttempts(settings)) {
    try {
      return await chromium.launch({
        ...options,
        headless: true,
        args: ['--hide-scrollbars', '--force-color-profile=srgb'],
      });
    } catch (error) {
      const name = options.executablePath ?? options.channel ?? 'chromium';
      failures.push(`${name}: ${errorMessage(error).split('\n')[0]}`);
    }
  }
  throw new Error(
    'No usable browser was found. Install Google Chrome or Microsoft Edge, or run ' +
      `"npx playwright-core@1.63.0 install chromium".\n${failures.join('\n')}`,
  );
}

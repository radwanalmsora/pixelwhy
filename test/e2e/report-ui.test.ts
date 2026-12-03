/** Loads the report webview in Chromium under the same strict CSP VS Code applies. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import { launchBrowser } from '../../src/core/browser';
import { normalizeConfig } from '../../src/core/config';
import { encodePng } from '../../src/core/png';
import { solid, tempDir } from '../helpers';

const media = path.resolve('media');
const dataUri = (width: number, height: number, rgba: [number, number, number, number]) =>
  `data:image/png;base64,${encodePng(solid(width, height, rgba)).toString('base64')}`;

const EVIL = '<img src=x onerror="window.__pwned=1">.css';

function sampleReport() {
  const images = (w: number, h: number) => ({
    before: dataUri(w, h, [250, 250, 252, 255]),
    after: dataUri(w, h, [240, 244, 255, 255]),
    highlight: dataUri(w, h, [200, 200, 200, 255]),
  });
  return {
    id: 'r1', createdAt: '2026-12-01T00:00:00Z', repoRoot: '/repo', appDirectory: '', framework: 'static',
    baseRef: 'HEAD', baseCommit: 'fc727bd0000000000000000000000000000000',
    changedFiles: [{ file: 'styles.css', status: 'modified', edits: 2 }], durationMs: 15000, outputDirectory: '/repo/.pixelwhy/reports/r1',
    warnings: ['Dependencies in package.json changed.'],
    views: [
      {
        id: 'v1', route: '/pricing.html', viewport: { name: 'Desktop', width: 1000, height: 700 }, colorScheme: 'light',
        width: 1000, height: 900, beforeSize: { width: 1000, height: 800 }, afterSize: { width: 1000, height: 900 }, changedPixels: 90000,
        images: images(1000, 900), warnings: ['New page error after your change: boom'],
        regions: [
          { id: 'v1-r1', x: 0, y: 236, width: 1000, height: 302, pixels: 83711, signature: 'a' },
          { id: 'v1-r2', x: 40, y: 20, width: 120, height: 30, pixels: 400, signature: 'b', accepted: true },
        ],
      },
      {
        id: 'v2', route: '/', viewport: { name: 'Mobile', width: 390, height: 844 }, colorScheme: 'light',
        width: 390, height: 800, beforeSize: { width: 390, height: 800 }, afterSize: { width: 390, height: 800 }, changedPixels: 0,
        images: images(390, 800), warnings: [], regions: [],
      },
    ],
  };
}

const withCause = (report: ReturnType<typeof sampleReport>) => {
  report.views[0]!.regions[0] = {
    ...report.views[0]!.regions[0]!,
    attribution: {
      confidence: 'confirmed', unitIds: ['u2', 'u3'], testRuns: 9, durationMs: 4200,
      locations: [
        { file: 'styles.css', line: 98, endLine: 98, kind: 'edit', removed: ['  padding: 24px;'], added: ['  padding: 56px 24px;'] },
        { file: EVIL, line: 3, endLine: 4, kind: 'edit', removed: [], added: ['<script>window.__pwned=1</script>', 'plain'] },
      ],
    },
  } as never;
  return report;
};

async function open(page: Page): Promise<string> {
  const harness = path.join(tempDir(), 'harness.html');
  writeFileSync(
    harness,
    `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: file:; style-src file:; script-src file:;">
<link rel="stylesheet" href="${pathToFileURL(path.join(media, 'report.css'))}"></head>
<body><div id="app" data-icon="${dataUri(8, 8, [124, 108, 255, 255])}"></div>
<script src="${pathToFileURL(path.join(media, 'report.js'))}"></script></body></html>`,
  );
  await page.addInitScript(() => {
    const w = window as any;
    w.__sent = [];
    w.__saved = undefined;
    w.acquireVsCodeApi = () => ({
      postMessage: (message: unknown) => w.__sent.push(message),
      getState: () => w.__saved,
      setState: (value: unknown) => (w.__saved = value),
    });
  });
  const violations: string[] = [];
  page.on('console', (message) => message.text().includes('Content Security Policy') && violations.push(message.text()));
  await page.goto(pathToFileURL(harness).href);
  return violations as unknown as string;
}

const post = (page: Page, message: object) => page.evaluate((m) => window.postMessage(m, '*'), message);
const sent = (page: Page) => page.evaluate(() => (window as any).__sent as any[]);

test('the report renders, selects, compares and talks to the extension', { timeout: 120_000 }, async (t) => {
  let browser;
  try {
    browser = await launchBrowser(normalizeConfig());
  } catch {
    return t.skip('no Chromium-based browser is installed');
  }
  try {
    const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
    const violations = (await open(page)) as unknown as string[];
    assert.deepEqual((await sent(page))[0], { type: 'ready' });
    assert.match(await page.locator('.empty h1').innerText(), /See what your change did/);
    assert.doesNotMatch(await page.locator('#app').innerText(), /null|undefined/);
    assert.ok((await page.locator('#app').evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft))) > 8, 'the page has padding');

    await post(page, { type: 'state', report: withCause(sampleReport()), live: true, busy: false });
    assert.match(await page.locator('.headline').innerText(), /1 of 2 views look different, 1 changed area, compared with HEAD \(fc727bd\)/);
    assert.equal(await page.locator('.tab').count(), 2);
    assert.doesNotMatch(await page.locator('#app').innerText(), /null|undefined/);
    assert.equal(await page.locator('.area').count(), 1, 'intended areas are hidden by default');
    assert.equal(await page.locator('.region').count(), 1);

    // The overlay is positioned from percentages set through the CSSOM, which the CSP allows.
    const stage = await page.locator('.stage').boundingBox();
    const box = await page.locator('.region').boundingBox();
    assert.ok(stage && box);
    assert.ok(Math.abs(box.height / stage.height - 302 / 900) < 0.01, 'region height follows the canvas');
    assert.ok(Math.abs(box.width / stage.width - 1) < 0.01);

    // The cause, with text from the project shown literally.
    assert.match(await page.locator('.badge').innerText(), /Confirmed cause/);
    assert.ok((await page.locator('.diff .line.add').allInnerTexts()).some((text) => text.includes('<script>window.__pwned=1</script>')));
    assert.equal(await page.locator('img[src="x"]').count(), 0);
    assert.equal(await page.evaluate(() => (window as any).__pwned), undefined);
    assert.match(await page.locator('.file-link').first().innerText(), /styles\.css:98/);
    assert.match(await page.locator('.file-link').nth(1).innerText(), /<img src=x onerror=.*\.css:3–4/);

    // Buttons post messages.
    await page.locator('.file-link').first().click();
    await page.getByRole('button', { name: 'Revert these lines' }).click();
    await page.getByRole('button', { name: 'Copy prompt' }).click();
    await page.getByRole('button', { name: 'Ask in chat' }).click();
    await page.getByRole('button', { name: 'Mark as intended' }).click();
    const messages = await sent(page);
    assert.deepEqual(messages.find((m) => m.type === 'open'), { type: 'open', file: 'styles.css', line: 98, endLine: 98 });
    for (const type of ['revert', 'copyPrompt', 'askChat', 'accept']) {
      assert.deepEqual(messages.find((m) => m.type === type), { type, viewId: 'v1', regionId: 'v1-r1' });
    }

    // Comparison modes and the slider.
    const handle = page.locator('.handle');
    assert.equal(await handle.getAttribute('aria-valuenow'), '50');
    await handle.focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Shift+ArrowRight');
    assert.equal(await handle.getAttribute('aria-valuenow'), '62');
    await page.getByRole('button', { name: 'Side by side' }).click();
    assert.equal(await page.locator('.pair .stage').count(), 2);
    await page.getByRole('button', { name: 'Changes' }).click();
    assert.equal(await page.locator('.pair').count(), 0);
    assert.equal(await page.locator('.stage img').count(), 1);
    assert.equal(((await page.evaluate(() => (window as any).__saved)) as any).mode, 'changes');

    // Showing intended areas, switching views, unchanged views.
    await page.getByLabel(/Show 1 marked as intended/).check();
    assert.equal(await page.locator('.area').count(), 2);
    await page.getByRole('tab', { name: /Mobile/ }).click();
    assert.match(await page.locator('.callout.ok').innerText(), /No visual changes on this view/);

    // Without a live session the trace button explains why it is disabled.
    await post(page, { type: 'state', report: sampleReport(), live: false, busy: false });
    await page.getByRole('tab', { name: /Desktop/ }).click();
    assert.equal(await page.getByRole('button', { name: 'Find the line responsible' }).isDisabled(), true);
    assert.match(await page.locator('.hint').last().innerText(), /session has ended/);

    // Busy state shows progress and cancel.
    await post(page, { type: 'state', report: sampleReport(), live: true, busy: true });
    await post(page, { type: 'progress', viewId: 'v1', regionId: 'v1-r1', text: 'Check 3: rendering with 1 of your edit' });
    assert.match(await page.locator('.progress .text').innerText(), /Check 3/);
    assert.match(await page.locator('.tracing .hint').innerText(), /Check 3/);
    await page.getByRole('button', { name: 'Cancel' }).click();
    assert.ok((await sent(page)).some((m) => m.type === 'cancel'));

    assert.deepEqual(violations, [], 'the page works without breaking the content security policy');
  } finally {
    await browser.close();
  }
});

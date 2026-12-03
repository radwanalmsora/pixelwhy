// Regenerates every image in images/ and media/icon.png from the SVG sources and a real scan.
//   npm run compile && npm run assets
// Needs a Chromium-based browser (Chrome, Edge or Playwright's Chromium) and ffmpeg for the GIF.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import { chromium } from 'playwright-core';

const root = path.resolve(import.meta.dirname, '..');
const require = createRequire(import.meta.url);
const images = path.join(root, 'images');
const shots = path.join(images, 'screenshots');
mkdirSync(shots, { recursive: true });

async function launch() {
  for (const options of [{ channel: 'chrome' }, { channel: 'msedge' }, {}]) {
    try {
      return await chromium.launch(options);
    } catch {
      // try the next browser
    }
  }
  throw new Error('No Chromium-based browser found.');
}

const themes = {
  dark: {
    vars: {
      'editor-background': '#1f1f1f', foreground: '#cccccc', descriptionForeground: '#9d9d9d', 'panel-border': '#2b2b2b',
      'sideBar-background': '#181818', 'editorWidget-background': '#202020', 'list-hoverBackground': '#2a2d2e',
      'list-activeSelectionBackground': '#04395e', 'list-activeSelectionForeground': '#ffffff', 'textLink-foreground': '#4daafc',
      'button-background': '#0078d4', 'button-foreground': '#ffffff', 'button-hoverBackground': '#026ec1',
      'button-secondaryBackground': '#313131', 'button-secondaryForeground': '#cccccc', 'button-secondaryHoverBackground': '#3c3c3c',
      focusBorder: '#0078d4', 'diffEditor-insertedLineBackground': 'rgba(155,185,85,0.2)', 'diffEditor-removedLineBackground': 'rgba(255,0,0,0.2)',
      'testing-iconPassed': '#73c991', 'editorWarning-foreground': '#cca700', errorForeground: '#f85149',
    },
    backdrop: 'linear-gradient(135deg,#0a0c1d,#1b1f4d)', titlebar: '#181818', tabs: '#181818', border: 'rgba(255,255,255,0.08)',
  },
  light: {
    vars: {
      'editor-background': '#ffffff', foreground: '#3b3b3b', descriptionForeground: '#6b6b6b', 'panel-border': '#e5e5e5',
      'sideBar-background': '#f8f8f8', 'editorWidget-background': '#f3f3f3', 'list-hoverBackground': '#f0f0f0',
      'list-activeSelectionBackground': '#dfe6f7', 'list-activeSelectionForeground': '#1f1f1f', 'textLink-foreground': '#005fb8',
      'button-background': '#005fb8', 'button-foreground': '#ffffff', 'button-hoverBackground': '#0258a8',
      'button-secondaryBackground': '#e8e8e8', 'button-secondaryForeground': '#3b3b3b', 'button-secondaryHoverBackground': '#dcdcdc',
      focusBorder: '#005fb8', 'diffEditor-insertedLineBackground': 'rgba(155,185,85,0.25)', 'diffEditor-removedLineBackground': 'rgba(255,0,0,0.12)',
      'testing-iconPassed': '#388a34', 'editorWarning-foreground': '#bf8803', errorForeground: '#cd3131',
    },
    backdrop: 'linear-gradient(135deg,#e9ecfb,#d5dafa)', titlebar: '#f0f0f0', tabs: '#f3f3f3', border: 'rgba(0,0,0,0.12)',
  },
};

function writePages(dir, themeName) {
  const theme = themes[themeName];
  const iconUrl = pathToFileURL(path.join(root, 'media', 'icon.png')).href;
  const vars = Object.entries(theme.vars).map(([k, v]) => `--vscode-${k}:${v};`).join('');
  const fonts = "--vscode-font-family:Inter,system-ui,sans-serif;--vscode-editor-font-family:'DejaVu Sans Mono',monospace;--vscode-font-size:13px;";
  writeFileSync(
    path.join(dir, 'harness.html'),
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>:root{${vars}${fonts}}</style>
<link rel="stylesheet" href="${pathToFileURL(path.join(root, 'media', 'report.css'))}"></head>
<body><div id="app" data-icon="${iconUrl}"></div>
<script src="${pathToFileURL(path.join(root, 'media', 'report.js'))}"></script></body></html>`,
  );
  const fg = theme.vars.foreground;
  writeFileSync(
    path.join(dir, 'window.html'),
    `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;height:100vh;display:grid;place-items:center;background:${theme.backdrop};font-family:Inter,sans-serif}
.window{width:1240px;height:840px;display:flex;flex-direction:column;overflow:hidden;border-radius:12px;background:${theme.vars['editor-background']};
box-shadow:0 34px 90px rgba(0,0,0,.45),0 0 0 1px ${theme.border}}
.titlebar{height:36px;flex:none;display:flex;align-items:center;gap:8px;padding:0 14px;background:${theme.titlebar};color:${theme.vars.descriptionForeground};font-size:12px}
.titlebar i{width:12px;height:12px;border-radius:50%;display:block}
.titlebar span{flex:1;text-align:center;margin-right:52px}
.tabs{height:35px;flex:none;display:flex;align-items:flex-end;background:${theme.tabs}}
.tab{height:35px;box-sizing:border-box;display:flex;align-items:center;gap:8px;padding:0 16px;background:${theme.vars['editor-background']};border-top:2px solid #7c6cff;color:${fg};font-size:13px}
.tab img{width:16px;height:16px;border-radius:4px}
iframe{flex:1;border:0;width:100%;background:${theme.vars['editor-background']}}
</style></head><body><div class="window">
<div class="titlebar"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i><span>demo-site — Visual Studio Code</span></div>
<div class="tabs"><div class="tab"><img src="${iconUrl}" alt="">PixelWhy Report</div></div>
<iframe src="harness.html" title="PixelWhy report"></iframe></div></body></html>`,
  );
  return path.join(dir, 'window.html');
}

const toFileUrls = (report) => ({
  ...report,
  views: report.views.map((view) => ({
    ...view,
    images: Object.fromEntries(Object.entries(view.images).map(([k, file]) => [k, pathToFileURL(file).href])),
  })),
});

async function openWindow(browser, dir, themeName) {
  const page = await browser.newPage({ viewport: { width: 1360, height: 920 }, deviceScaleFactor: 1.5 });
  await page.addInitScript(() => {
    window.__sent = [];
    window.acquireVsCodeApi = () => ({ postMessage: (m) => window.__sent.push(m), getState: () => undefined, setState: () => undefined });
  });
  await page.goto(pathToFileURL(writePages(dir, themeName)).href);
  const frame = page.frames().find((f) => f.url().endsWith('harness.html'));
  await frame.waitForSelector('.empty');
  const send = (message) => frame.evaluate((m) => window.postMessage(m, '*'), message);
  return { page, frame, send };
}

async function settle(page) {
  await page.waitForTimeout(350);
}

async function main() {
  mkdirSync(path.join(root, 'out', 'assets'), { recursive: true });
  const bundle = path.join(root, 'out', 'assets', 'demo.cjs');
  await esbuild.build({
    entryPoints: [path.join(root, 'scripts', 'assets', 'demo.ts')],
    bundle: true, platform: 'node', format: 'cjs', outfile: bundle, external: ['playwright-core'], logLevel: 'warning',
  });
  const browser = await launch();
  const work = mkdtempSync(path.join(os.tmpdir(), 'pixelwhy-assets-'));
  let demo;
  try {
    // 1. Vector graphics.
    const icon = `data:image/png;base64,${readFileSync(path.join(root, 'media', 'icon.png')).toString('base64')}`;
    const render = async (svgFile, outFile, width, height, scale = 1) => {
      const svg = readFileSync(svgFile, 'utf8').replaceAll('{{ICON}}', icon);
      const temp = path.join(work, path.basename(svgFile));
      writeFileSync(temp, svg);
      const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
      await page.goto(pathToFileURL(temp).href);
      await page.waitForTimeout(300);
      await page.screenshot({ path: outFile, omitBackground: true, clip: { x: 0, y: 0, width, height } });
      await page.close();
    };
    await render(path.join(root, 'media', 'icon.svg'), path.join(root, 'media', 'icon.png'), 256, 256);
    await render(path.join(images, 'src', 'banner.svg'), path.join(images, 'banner.png'), 1280, 640);
    writeFileSync(path.join(images, 'social-preview.png'), readFileSync(path.join(images, 'banner.png')));
    await render(path.join(images, 'src', 'how-it-works.svg'), path.join(images, 'how-it-works.png'), 1280, 460);
    await render(path.join(images, 'src', 'agents.svg'), path.join(images, 'agents.png'), 1280, 400);

    // 2. A real scan of the demo site.
    const { runDemo } = require(bundle);
    demo = await runDemo(root);
    const { selected } = demo;
    const traced = toFileUrls(demo.report);
    const untraced = toFileUrls(demo.untraced);
    const pick = { type: 'select', ...selected };

    // 3. Screenshots of the real report UI, in a dark and a light window.
    for (const themeName of ['dark', 'light']) {
      const { page, frame, send } = await openWindow(browser, work, themeName);
      await send({ type: 'state', report: traced, live: true, busy: false });
      await send(pick);
      await settle(page);
      await frame.locator('.handle').focus();
      await page.keyboard.press('Shift+ArrowLeft');
      await page.keyboard.press('ArrowLeft');
      await settle(page);
      await page.screenshot({ path: path.join(shots, `report-${themeName}.png`) });
      if (themeName === 'dark') {
        await frame.locator('.sidebar').screenshot({ path: path.join(shots, 'cause-dark.png') });
      }
      await page.close();
    }

    // 4. The animated walkthrough, built from the same UI.
    const { page, frame, send } = await openWindow(browser, work, 'dark');
    const frames = [];
    const capture = async (name, seconds) => {
      await settle(page);
      const file = path.join(work, `frame-${String(frames.length).padStart(2, '0')}.png`);
      await page.screenshot({ path: file });
      frames.push({ file, seconds, name });
    };
    await send({ type: 'state', report: untraced, live: true, busy: false });
    await send(pick);
    await frame.locator('.handle').focus();
    await capture('report', 1.6);
    for (let i = 0; i < 2; i++) await page.keyboard.press('Shift+ArrowLeft');
    await capture('slide-left', 0.9);
    for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowRight');
    await capture('slide-right', 0.9);
    await frame.getByRole('button', { name: 'Find the line responsible' }).hover();
    await capture('hover', 1.0);
    await send({ type: 'state', report: untraced, live: true, busy: true });
    await send({ type: 'progress', ...selected, text: 'Check 1: rendering without your edits' });
    await capture('check-1', 0.9);
    await send({ type: 'progress', ...selected, text: 'Check 3: rendering with 2 of your edits' });
    await capture('check-3', 0.9);
    await send({ type: 'state', report: traced, live: true, busy: false });
    await send(pick);
    await frame.locator('.handle').focus();
    await capture('cause', 3.2);
    await page.close();

    const list = path.join(work, 'frames.txt');
    writeFileSync(list, frames.map((f) => `file '${f.file}'\nduration ${f.seconds}`).join('\n') + `\nfile '${frames.at(-1).file}'\n`);
    const gif = path.join(shots, 'demo.gif');
    const filter = 'fps=12,scale=1000:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5';
    const result = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-vf', filter, '-loop', '0', gif]);
    if (result.status !== 0) console.warn('ffmpeg is missing or failed; demo.gif was not updated.');
    console.log('Assets written to images/ and media/icon.png');
  } finally {
    await browser.close();
    demo?.cleanup();
    rmSync(work, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

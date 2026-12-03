import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentPrompt, changedViews, formatReport, headline, regionNumber } from '../../src/core/report';
import type { ScanReport } from '../../src/core/types';

const report: ScanReport = {
  id: 'r1', createdAt: '2026-12-01T00:00:00Z', repoRoot: '/repo', appDirectory: '', framework: 'static',
  baseRef: 'HEAD', baseCommit: 'fc727bd0000000000000000000000000000000', changedFiles: [{ file: 'styles.css', status: 'modified', edits: 2 }],
  warnings: [], durationMs: 1000, outputDirectory: '/repo/.pixelwhy/reports/r1',
  views: [
    {
      id: 'v1', route: '/pricing.html', viewport: { name: 'Desktop', width: 1280, height: 800 }, colorScheme: 'light',
      width: 1280, height: 900, beforeSize: { width: 1280, height: 800 }, afterSize: { width: 1280, height: 900 }, changedPixels: 5000,
      images: { before: '/b.png', after: '/a.png', highlight: '/h.png' }, warnings: [],
      regions: [
        { id: 'v1-r1', x: 0, y: 10, width: 100, height: 40, pixels: 900, signature: 's1', accepted: true },
        {
          id: 'v1-r2', x: 20, y: 300, width: 300, height: 200, pixels: 4100, signature: 's2',
          attribution: {
            confidence: 'confirmed', unitIds: ['u1'], testRuns: 9, durationMs: 4200,
            locations: [{ file: 'styles.css', line: 98, endLine: 98, kind: 'edit', removed: ['padding: 24px;'], added: ['padding: 56px 24px;'] }],
          },
        },
      ],
    },
    {
      id: 'v2', route: '/', viewport: { name: 'Mobile', width: 390, height: 844 }, colorScheme: 'light',
      width: 390, height: 800, beforeSize: { width: 390, height: 800 }, afterSize: { width: 390, height: 800 }, changedPixels: 0,
      images: { before: '/b2.png', after: '/a2.png', highlight: '/a2.png' }, warnings: [], regions: [],
    },
  ],
};

test('the headline counts only areas that are not marked as intended', () => {
  assert.equal(headline(report), '1 of 2 views look different (1 changed area).');
  assert.equal(changedViews(report).length, 1);
  assert.equal(regionNumber(report.views[0]!, report.views[0]!.regions[1]!), 2);
});

test('the text report names the file, the line and the diff', () => {
  const text = formatReport(report);
  assert.match(text, /compared the working copy with HEAD \(fc727bd\)/);
  assert.match(text, /Area 2: 300x200px at x=20, y=300/);
  assert.match(text, /Confirmed cause:/);
  assert.match(text, /styles\.css:98/);
  assert.match(text, /- padding: 24px;/);
  assert.match(text, /\+ padding: 56px 24px;/);
  assert.doesNotMatch(text, /Area 1:/);
  assert.match(text, /Unchanged: \/ at Mobile/);
});

test('the agent prompt is self-contained', () => {
  const prompt = agentPrompt(report, report.views[0]!, report.views[0]!.regions[1]!);
  assert.match(prompt, /Page: \/pricing\.html at Desktop/);
  assert.match(prompt, /```diff/);
  assert.match(prompt, /not intended/);
});

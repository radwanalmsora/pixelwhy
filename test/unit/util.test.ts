import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CancelledError, globToRegExp, mapLimit, matchesAny, newId, sleep, stripAnsi } from '../../src/core/util';

test('globs follow the usual rules', () => {
  assert.ok(globToRegExp('**/*.test.*').test('src/a/b.test.ts'));
  assert.ok(globToRegExp('**/*.test.*').test('b.test.ts'));
  assert.ok(!globToRegExp('*.css').test('src/a.css'));
  assert.ok(globToRegExp('.github/**').test('.github/workflows/ci.yml'));
  assert.ok(globToRegExp('src/*.{ts,tsx}').test('src/app.tsx'));
  assert.ok(globToRegExp('file?.js').test('file1.js'));
  assert.ok(matchesAny('docs/README.md', ['**/README.md']));
  assert.ok(!matchesAny('src/index.ts', ['**/README.md', '.github/**']));
});

test('mapLimit keeps order and never exceeds the limit', async () => {
  let running = 0;
  let peak = 0;
  const results = await mapLimit([5, 1, 4, 2, 3, 0], 2, async (n) => {
    peak = Math.max(peak, ++running);
    await sleep(n * 3);
    running--;
    return n * 10;
  });
  assert.deepEqual(results, [50, 10, 40, 20, 30, 0]);
  assert.ok(peak <= 2);
});

test('sleep can be cancelled', async () => {
  const abort = new AbortController();
  const pending = sleep(10_000, abort.signal);
  abort.abort();
  await assert.rejects(pending, CancelledError);
});

test('ids sort by time and ANSI codes are removed', () => {
  assert.ok(newId(new Date('2026-01-01T00:00:00Z')) < newId(new Date('2026-01-02T00:00:00Z')));
  assert.equal(stripAnsi('\u001b[32mready\u001b[0m in 120 ms'), 'ready in 120 ms');
});

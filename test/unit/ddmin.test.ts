import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BudgetExceededError, ddmin, split } from '../../src/core/ddmin';

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

test('split makes near-equal chunks without empties', () => {
  assert.deepEqual(split([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4, 5]]);
  assert.deepEqual(split([1, 2], 5), [[1], [2]]);
});

test('finds a single culprit among many', async () => {
  let tests = 0;
  const { result, complete } = await ddmin(range(64), async (subset) => {
    tests++;
    return subset.includes(41);
  });
  assert.deepEqual(result, [41]);
  assert.equal(complete, true);
  assert.ok(tests < 24, `used ${tests} tests`);
});

test('keeps edits that are only guilty together', async () => {
  const { result } = await ddmin(range(32), async (subset) => subset.includes(5) && subset.includes(27));
  assert.deepEqual(result.sort((a, b) => a - b), [5, 27]);
});

test('stops cleanly when the budget runs out', async () => {
  let budget = 3;
  const { result, complete } = await ddmin(range(64), async (subset) => {
    if (budget-- <= 0) throw new BudgetExceededError();
    return subset.includes(7);
  });
  assert.equal(complete, false);
  assert.ok(result.includes(7));
});

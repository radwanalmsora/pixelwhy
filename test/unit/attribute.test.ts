import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isolateCause, toLocations } from '../../src/core/attribute';
import type { ChangeUnit } from '../../src/core/changes';

function unit(id: string, file: string, line: number, insert: string[] = ['x\n'], remove: string[] = ['y\n']): ChangeUnit {
  return { id, file, kind: 'edit', oldStart: line, oldLines: remove.length, newStart: line, newLines: insert.length, insert, remove };
}

const units = [unit('u1', 'a.css', 3), unit('u2', 'a.css', 10), unit('u3', 'b.html', 4), unit('u4', 'c.js', 8)];
const ids = (subset: ChangeUnit[]) => subset.map((u) => u.id);

test('confirmed: one edit reproduces the change and the rest do not', async () => {
  const result = await isolateCause(units, async (subset) => ids(subset).includes('u3'), { maxRuns: 50 });
  assert.equal(result.confidence, 'confirmed');
  assert.deepEqual(ids(result.units), ['u3']);
});

test('sufficient: another edit can also cause the change', async () => {
  const result = await isolateCause(units, async (subset) => ids(subset).includes('u1') || ids(subset).includes('u4'), { maxRuns: 50 });
  assert.equal(result.confidence, 'sufficient');
  assert.equal(result.units.length, 1);
});

test('two edits that only matter together are both reported', async () => {
  const result = await isolateCause(
    units,
    async (subset) => ids(subset).includes('u2') && ids(subset).includes('u4'),
    { maxRuns: 80 },
  );
  assert.equal(result.confidence, 'confirmed');
  assert.deepEqual(ids(result.units).sort(), ['u2', 'u4']);
});

test('unstable: the area differs even without any edits', async () => {
  const result = await isolateCause(units, async () => true, { maxRuns: 10 });
  assert.equal(result.confidence, 'unstable');
  assert.equal(result.units.length, 0);
});

test('unstable: the change cannot be reproduced with all edits', async () => {
  const result = await isolateCause(units, async () => false, { maxRuns: 10 });
  assert.equal(result.confidence, 'unstable');
});

test('incomplete: running out of renders still narrows the search', async () => {
  const many = Array.from({ length: 40 }, (_, i) => unit(`m${i}`, `f${i}.css`, 1));
  const result = await isolateCause(many, async (subset) => ids(subset).includes('m23'), { maxRuns: 5 });
  assert.equal(result.confidence, 'incomplete');
  assert.ok(ids(result.units).includes('m23'));
  assert.ok(result.runs <= 5);
});

test('a multi-line edit is narrowed down to single lines', async () => {
  const wide: ChangeUnit = {
    id: 'w1', file: 's.css', kind: 'edit', oldStart: 5, oldLines: 3, newStart: 5, newLines: 3,
    insert: ['a\n', 'B\n', 'c\n'], remove: ['a0\n', 'b0\n', 'c0\n'],
  };
  const result = await isolateCause([wide, unit('u9', 'z.css', 1)], async (subset) => subset.some((u) => u.insert.includes('B\n')), { maxRuns: 50 });
  assert.equal(result.confidence, 'confirmed');
  assert.equal(result.units.length, 1);
  assert.equal(result.units[0]!.newStart, 6);
});

test('toLocations merges neighbouring lines and decodes UTF-8', () => {
  const utf8 = Buffer.from('color: “blue”;\n', 'utf8').toString('latin1');
  const locations = toLocations([
    unit('a', 'a.css', 4, ['x\n']),
    unit('b', 'a.css', 5, [utf8]),
    unit('c', 'a.css', 20, ['y\n']),
  ]);
  assert.equal(locations.length, 2);
  assert.equal(locations[0]!.line, 4);
  assert.equal(locations[0]!.endLine, 5);
  assert.deepEqual(locations[0]!.added, ['x', 'color: “blue”;']);
});

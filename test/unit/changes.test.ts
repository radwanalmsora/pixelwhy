import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import path from 'node:path';
import { writeFileSync } from 'node:fs';
import {
  applyUnits,
  hunkUnits,
  parseHunkHeaders,
  refineUnit,
  revertUnits,
  splitLines,
  type ChangeUnit,
} from '../../src/core/changes';
import { random, tempDir } from '../helpers';

function unitsFor(base: string, next: string): ChangeUnit[] {
  const dir = tempDir();
  writeFileSync(path.join(dir, 'a.txt'), base, 'latin1');
  writeFileSync(path.join(dir, 'b.txt'), next, 'latin1');
  const out = spawnSync('git', ['diff', '--no-index', '--no-color', '-U0', '--inter-hunk-context=0', 'a.txt', 'b.txt'], {
    cwd: dir,
    encoding: 'latin1',
  }).stdout;
  let counter = 0;
  return hunkUnits('a.txt', base, next, parseHunkHeaders(out), () => `u${++counter}`);
}

test('parseHunkHeaders reads counts and defaults a missing count to one line', () => {
  const headers = parseHunkHeaders('@@ -3 +3 @@\n-a\n+b\n@@ -10,0 +11,2 @@\n+x\n+y\n@@ -20,2 +22,0 @@\n-p\n-q\n');
  assert.deepEqual(headers, [
    { oldStart: 3, oldLines: 1, newStart: 3, newLines: 1 },
    { oldStart: 10, oldLines: 0, newStart: 11, newLines: 2 },
    { oldStart: 20, oldLines: 2, newStart: 22, newLines: 0 },
  ]);
});

test('splitLines keeps line endings and a final line without one', () => {
  assert.deepEqual(splitLines('a\nb\r\nc'), ['a\n', 'b\r\n', 'c']);
  assert.deepEqual(splitLines(''), []);
});

test('hand-written edits apply and revert exactly', () => {
  const base = 'one\ntwo\nthree\nfour\nfive\n';
  const next = 'one\nTWO\nthree\nfive\nsix\n';
  const units = unitsFor(base, next);
  assert.equal(applyUnits(base, units), next);
  assert.equal(applyUnits(base, []), base);
  assert.equal(revertUnits(next, units), base);
  const [first] = units;
  assert.equal(revertUnits(next, [first!]), 'one\ntwo\nthree\nfive\nsix\n');
});

test('edits survive CRLF files and a missing final newline', () => {
  const base = 'a\r\nb\r\nc';
  const next = 'a\r\nB\r\nc\r\nd';
  const units = unitsFor(base, next);
  assert.equal(applyUnits(base, units), next);
  assert.equal(revertUnits(next, units), base);
});

test('applying and reverting random edit sets always agree (property test)', () => {
  const rand = random(20261201);
  const pick = (n: number) => Math.floor(rand() * n);
  for (let round = 0; round < 60; round++) {
    const eol = rand() < 0.25 ? '\r\n' : '\n';
    const baseLines = Array.from({ length: 3 + pick(22) }, (_, i) => `line ${i} ${'abcdef'.slice(0, pick(6))}`);
    const nextLines = [...baseLines];
    for (let edit = 0, edits = 1 + pick(6); edit < edits; edit++) {
      const at = pick(nextLines.length);
      const op = pick(3);
      if (op === 0) nextLines[at] = `changed ${round}.${edit}`;
      else if (op === 1 && nextLines.length > 2) nextLines.splice(at, 1 + pick(2));
      else nextLines.splice(at, 0, ...Array.from({ length: 1 + pick(3) }, (_, k) => `new ${round}.${edit}.${k}`));
    }
    const trailing = rand() < 0.8 ? eol : '';
    const base = baseLines.join(eol) + eol;
    const next = nextLines.join(eol) + trailing;
    if (base === next) continue;
    const units = unitsFor(base, next);
    assert.equal(applyUnits(base, units), next, `round ${round}: apply all`);

    const refined = units.flatMap(refineUnit);
    assert.equal(applyUnits(base, refined), next, `round ${round}: apply all refined`);

    const subset = units.filter(() => rand() < 0.5);
    const rest = units.filter((unit) => !subset.includes(unit));
    assert.equal(revertUnits(next, subset), applyUnits(base, rest), `round ${round}: revert equals compose`);
  }
});

test('refineUnit splits a multi-line replacement into one-line edits that compose', () => {
  const base = 'a\nb\nc\nd\n';
  const next = 'a\nB\nC\nd\n';
  const [unit] = unitsFor(base, next);
  const parts = refineUnit(unit!);
  assert.equal(parts.length, 2);
  assert.equal(applyUnits(base, [parts[0]!]), 'a\nB\nc\nd\n');
  assert.equal(applyUnits(base, [parts[1]!]), 'a\nb\nC\nd\n');
  assert.equal(applyUnits(base, parts), next);
});

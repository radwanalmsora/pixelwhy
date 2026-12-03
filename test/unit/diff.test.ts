import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeMask, countMarked, dilate, findRegions, matchScore, renderHighlight, unionMask } from '../../src/core/diff';
import { paint, solid } from '../helpers';

const RED: [number, number, number, number] = [220, 30, 30, 255];

test('identical images have no changed pixels', () => {
  const a = solid(40, 30);
  assert.equal(countMarked(changeMask(a, solid(40, 30), 0.03)), 0);
});

test('a painted block is found with the right size', () => {
  const a = solid(100, 80);
  const b = solid(100, 80);
  paint(b, 10, 20, 30, 15, RED);
  const mask = changeMask(a, b, 0.03);
  assert.equal(countMarked(mask), 30 * 15);
  const [region] = findRegions(mask);
  assert.deepEqual({ x: region!.x, y: region!.y, width: region!.width, height: region!.height }, { x: 10, y: 20, width: 30, height: 15 });
});

test('tiny colour differences stay below the threshold, big ones do not', () => {
  const a = solid(20, 20, [200, 200, 200, 255]);
  const faint = solid(20, 20, [202, 200, 200, 255]);
  const strong = solid(20, 20, [120, 200, 200, 255]);
  assert.equal(countMarked(changeMask(a, faint, 0.1)), 0);
  assert.equal(countMarked(changeMask(a, strong, 0.1)), 400);
});

test('extra height in one image counts as changed', () => {
  const mask = changeMask(solid(50, 50), solid(50, 70), 0.03);
  assert.equal(mask.height, 70);
  assert.equal(countMarked(mask), 50 * 20);
});

test('areas that are far apart stay separate and near ones merge', () => {
  const far = { width: 400, height: 300, data: new Uint8Array(400 * 300) };
  const mark = (x: number, y: number) => {
    for (let dy = 0; dy < 10; dy++) for (let dx = 0; dx < 10; dx++) far.data[(y + dy) * 400 + x + dx] = 1;
  };
  mark(10, 10);
  mark(300, 200);
  assert.equal(findRegions(far).length, 2);
  mark(24, 10);
  assert.equal(findRegions(far).length, 2);
  mark(60, 10);
  assert.equal(findRegions(far).length, 2);
  const merged = findRegions(far, { mergeGap: 60 });
  assert.equal(merged.length, 2);
  assert.ok(merged[0]!.width >= 60);
});

test('minPixels drops specks', () => {
  const mask = { width: 50, height: 50, data: new Uint8Array(2500) };
  mask.data[10 * 50 + 10] = 1;
  assert.equal(findRegions(mask, { minPixels: 4 }).length, 0);
  assert.equal(findRegions(mask, { minPixels: 1 }).length, 1);
});

test('dilate and unionMask grow and combine marks', () => {
  const mask = { width: 9, height: 9, data: new Uint8Array(81) };
  mask.data[4 * 9 + 4] = 1;
  assert.equal(countMarked(dilate(mask, 2)), 25);
  const other = { width: 9, height: 9, data: new Uint8Array(81) };
  other.data[0] = 1;
  assert.equal(countMarked(unionMask(mask, other)), 2);
});

test('matchScore is 1 when the candidate reproduces the change and 0 when it does not', () => {
  const before = solid(60, 60);
  const after = solid(60, 60);
  paint(after, 10, 10, 20, 20, RED);
  const region = { x: 10, y: 10, width: 20, height: 20 };
  assert.equal(matchScore(before, after, after, region, 0.03), 1);
  assert.equal(matchScore(before, after, before, region, 0.03), 0);
  const noise = changeMask(before, after, 0.03);
  assert.equal(matchScore(before, after, after, region, 0.03, noise), 0, 'ignored pixels are not counted');
});

test('renderHighlight paints changed pixels magenta', () => {
  const after = solid(4, 4);
  const mask = { width: 4, height: 4, data: new Uint8Array(16) };
  mask.data[5] = 1;
  const image = renderHighlight(after, mask);
  assert.deepEqual([...image.data.subarray(5 * 4, 5 * 4 + 4)], [255, 45, 125, 255]);
});

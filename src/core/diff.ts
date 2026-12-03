import type { Image } from './png';
import type { Rect, Region } from './types';

export interface Mask {
  width: number;
  height: number;
  /** 1 byte per pixel, 1 = marked. */
  data: Uint8Array;
}

/** Largest possible value of the YIQ color distance. */
const MAX_DELTA = 35215;

export const deltaLimit = (threshold: number): number => MAX_DELTA * threshold * threshold;

/** Perceptual color distance in YIQ space (the metric popularised by pixelmatch). */
function colorDelta(a: Uint8Array, i: number, b: Uint8Array, j: number): number {
  const blend = (channel: number, alpha: number) => 255 + ((channel - 255) * alpha) / 255;
  const r1 = blend(a[i]!, a[i + 3]!);
  const g1 = blend(a[i + 1]!, a[i + 3]!);
  const b1 = blend(a[i + 2]!, a[i + 3]!);
  const r2 = blend(b[j]!, b[j + 3]!);
  const g2 = blend(b[j + 1]!, b[j + 3]!);
  const b2 = blend(b[j + 2]!, b[j + 3]!);
  const y = (r1 - r2) * 0.29889531 + (g1 - g2) * 0.58662247 + (b1 - b2) * 0.11448223;
  const iq = (r1 - r2) * 0.59597799 - (g1 - g2) * 0.2741761 - (b1 - b2) * 0.32180189;
  const q = (r1 - r2) * 0.21147017 - (g1 - g2) * 0.52261711 + (b1 - b2) * 0.31114694;
  return 0.5053 * y * y + 0.299 * iq * iq + 0.1957 * q * q;
}

/** True when the two images visibly differ at (x, y). A pixel present in only one image counts. */
export function differsAt(a: Image, b: Image, x: number, y: number, limit: number): boolean {
  const inA = x < a.width && y < a.height;
  const inB = x < b.width && y < b.height;
  if (!inA || !inB) return inA !== inB;
  const i = (y * a.width + x) * 4;
  const j = (y * b.width + x) * 4;
  const d = a.data;
  const e = b.data;
  if (d[i] === e[j] && d[i + 1] === e[j + 1] && d[i + 2] === e[j + 2] && d[i + 3] === e[j + 3]) return false;
  return colorDelta(d, i, e, j) > limit;
}

const marked = (mask: Mask | undefined, x: number, y: number): boolean =>
  !!mask && x < mask.width && y < mask.height && mask.data[y * mask.width + x] === 1;

export function changeMask(a: Image, b: Image, threshold: number, ignore?: Mask): Mask {
  const width = Math.max(a.width, b.width);
  const height = Math.max(a.height, b.height);
  const data = new Uint8Array(width * height);
  const limit = deltaLimit(threshold);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!marked(ignore, x, y) && differsAt(a, b, x, y, limit)) data[y * width + x] = 1;
    }
  }
  return { width, height, data };
}

export function countMarked(mask: Mask): number {
  let total = 0;
  for (const value of mask.data) total += value;
  return total;
}

/** Grows marked areas by `radius` pixels, used to cover anti-aliasing around dynamic content. */
export function dilate(mask: Mask, radius: number): Mask {
  const { width, height } = mask;
  const data = new Uint8Array(mask.data);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!mask.data[y * width + x]) continue;
      for (let ny = Math.max(0, y - radius); ny <= Math.min(height - 1, y + radius); ny++) {
        data.fill(1, ny * width + Math.max(0, x - radius), ny * width + Math.min(width, x + radius + 1));
      }
    }
  }
  return { width, height, data };
}

export function unionMask(a: Mask, b: Mask): Mask {
  const width = Math.max(a.width, b.width);
  const height = Math.max(a.height, b.height);
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (marked(a, x, y) || marked(b, x, y)) data[y * width + x] = 1;
    }
  }
  return { width, height, data };
}

export interface RegionOptions {
  cell?: number;
  /** Cells this far apart still belong to the same area. */
  reach?: number;
  /** Areas closer than this many pixels are merged. */
  mergeGap?: number;
  minPixels?: number;
  maxRegions?: number;
}

interface Box {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  pixels: number;
}

const near = (a: Box, b: Box, gap: number) =>
  a.x1 - gap <= b.x2 && b.x1 - gap <= a.x2 && a.y1 - gap <= b.y2 && b.y1 - gap <= a.y2;

/** Groups changed pixels into rectangles, ordered from top to bottom. */
export function findRegions(mask: Mask, options: RegionOptions = {}): Region[] {
  const { cell = 8, reach = 2, mergeGap = 28, minPixels = 1, maxRegions = 24 } = options;
  const cols = Math.ceil(mask.width / cell);
  const rows = Math.ceil(mask.height / cell);
  const cells: (Box | undefined)[] = new Array(cols * rows);

  for (let y = 0; y < mask.height; y++) {
    for (let x = 0; x < mask.width; x++) {
      if (!mask.data[y * mask.width + x]) continue;
      const key = Math.floor(y / cell) * cols + Math.floor(x / cell);
      const box = cells[key];
      if (!box) {
        cells[key] = { x1: x, y1: y, x2: x, y2: y, pixels: 1 };
      } else {
        box.x1 = Math.min(box.x1, x);
        box.x2 = Math.max(box.x2, x);
        box.y2 = y;
        box.pixels++;
      }
    }
  }

  const visited = new Uint8Array(cols * rows);
  let boxes: Box[] = [];
  for (let start = 0; start < cells.length; start++) {
    if (!cells[start] || visited[start]) continue;
    const merged: Box = { ...cells[start]!, pixels: 0 };
    const queue = [start];
    visited[start] = 1;
    while (queue.length) {
      const key = queue.pop()!;
      const box = cells[key]!;
      merged.x1 = Math.min(merged.x1, box.x1);
      merged.y1 = Math.min(merged.y1, box.y1);
      merged.x2 = Math.max(merged.x2, box.x2);
      merged.y2 = Math.max(merged.y2, box.y2);
      merged.pixels += box.pixels;
      const cx = key % cols;
      const cy = Math.floor(key / cols);
      for (let ny = Math.max(0, cy - reach); ny <= Math.min(rows - 1, cy + reach); ny++) {
        for (let nx = Math.max(0, cx - reach); nx <= Math.min(cols - 1, cx + reach); nx++) {
          const neighbour = ny * cols + nx;
          if (cells[neighbour] && !visited[neighbour]) {
            visited[neighbour] = 1;
            queue.push(neighbour);
          }
        }
      }
    }
    if (merged.pixels >= minPixels) boxes.push(merged);
  }

  // Merge neighbouring rectangles, such as the lines of one shifted block of text.
  for (let changed = true; changed; ) {
    changed = false;
    for (let i = 0; i < boxes.length; i++) {
      for (let j = boxes.length - 1; j > i; j--) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        if (!near(a, b, mergeGap)) continue;
        boxes[i] = {
          x1: Math.min(a.x1, b.x1),
          y1: Math.min(a.y1, b.y1),
          x2: Math.max(a.x2, b.x2),
          y2: Math.max(a.y2, b.y2),
          pixels: a.pixels + b.pixels,
        };
        boxes.splice(j, 1);
        changed = true;
      }
    }
  }

  boxes = boxes
    .sort((a, b) => b.pixels - a.pixels)
    .slice(0, maxRegions)
    .sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1);
  return boxes.map((box) => ({
    x: box.x1,
    y: box.y1,
    width: box.x2 - box.x1 + 1,
    height: box.y2 - box.y1 + 1,
    pixels: box.pixels,
  }));
}

/**
 * Of the pixels that changed between `before` and `after` inside `region`, the
 * share that `candidate` renders like `after`. 1 means the change is fully reproduced.
 */
export function matchScore(
  before: Image,
  after: Image,
  candidate: Image,
  region: Rect,
  threshold: number,
  ignore?: Mask,
): number {
  const limit = deltaLimit(threshold);
  let expected = 0;
  let matched = 0;
  for (let y = region.y; y < region.y + region.height; y++) {
    for (let x = region.x; x < region.x + region.width; x++) {
      if (marked(ignore, x, y) || !differsAt(before, after, x, y, limit)) continue;
      expected++;
      if (!differsAt(candidate, after, x, y, limit)) matched++;
    }
  }
  return expected === 0 ? 0 : matched / expected;
}

/** The new screenshot washed out, with changed pixels in magenta. */
export function renderHighlight(after: Image, mask: Mask): Image {
  const { width, height } = mask;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (mask.data[y * width + x]) {
        data.set([255, 45, 125, 255], o);
        continue;
      }
      let value = 205;
      if (x < after.width && y < after.height) {
        const i = (y * after.width + x) * 4;
        const luma = after.data[i]! * 0.299 + after.data[i + 1]! * 0.587 + after.data[i + 2]! * 0.114;
        value = Math.round(luma * 0.35 + 160);
      }
      data.set([value, value, value, 255], o);
    }
  }
  return { width, height, data };
}

/**
 * A small PNG codec for 8-bit, non-interlaced images, which is what browser
 * screenshots are. Keeping it here avoids image-processing dependencies.
 */
import { deflateSync, inflateSync } from 'node:zlib';
import type { Rect } from './types';

export interface Image {
  width: number;
  height: number;
  /** RGBA, 4 bytes per pixel. */
  data: Uint8Array;
}

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };

export function decodePng(buffer: Buffer): Image {
  if (!buffer.subarray(0, 8).equals(SIGNATURE)) throw new Error('Not a PNG file.');
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = -1;
  const compressed: Buffer[] = [];

  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9]!;
      if (data[8] !== 8 || data[12] !== 0 || !(colorType in CHANNELS)) {
        throw new Error('Unsupported PNG: only 8-bit, non-interlaced, non-palette images are supported.');
      }
    } else if (type === 'IDAT') {
      compressed.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }
  const channels = CHANNELS[colorType];
  if (!channels || !width || !height) throw new Error('Invalid PNG header.');

  const raw = inflateSync(Buffer.concat(compressed));
  const stride = width * channels;
  if (raw.length < (stride + 1) * height) throw new Error('Truncated PNG data.');
  const pixels = unfilter(raw, stride, height, channels);

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, p = 0, o = 0; i < width * height; i++, p += channels, o += 4) {
    if (channels >= 3) {
      rgba[o] = pixels[p]!;
      rgba[o + 1] = pixels[p + 1]!;
      rgba[o + 2] = pixels[p + 2]!;
      rgba[o + 3] = channels === 4 ? pixels[p + 3]! : 255;
    } else {
      rgba[o] = rgba[o + 1] = rgba[o + 2] = pixels[p]!;
      rgba[o + 3] = channels === 2 ? pixels[p + 1]! : 255;
    }
  }
  return { width, height, data: rgba };
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function unfilter(raw: Buffer, stride: number, height: number, bpp: number): Uint8Array {
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const source = y * (stride + 1) + 1;
    const row = y * stride;
    const prior = row - stride;
    out.set(raw.subarray(source, source + stride), row);
    if (filter === 1) {
      for (let x = bpp; x < stride; x++) out[row + x] = out[row + x]! + out[row + x - bpp]!;
    } else if (filter === 2) {
      if (y > 0) for (let x = 0; x < stride; x++) out[row + x] = out[row + x]! + out[prior + x]!;
    } else if (filter === 3) {
      for (let x = 0; x < stride; x++) {
        const left = x >= bpp ? out[row + x - bpp]! : 0;
        const up = y > 0 ? out[prior + x]! : 0;
        out[row + x] = out[row + x]! + ((left + up) >> 1);
      }
    } else if (filter === 4) {
      for (let x = 0; x < stride; x++) {
        const left = x >= bpp ? out[row + x - bpp]! : 0;
        const up = y > 0 ? out[prior + x]! : 0;
        const upLeft = y > 0 && x >= bpp ? out[prior + x - bpp]! : 0;
        out[row + x] = out[row + x]! + paeth(left, up, upLeft);
      }
    } else if (filter !== 0) {
      throw new Error(`Unknown PNG filter ${filter}.`);
    }
  }
  return out;
}

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

export function encodePng(image: Image): Buffer {
  const { width, height, data } = image;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) raw.set(data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** The part of `image` inside `rect`, clipped to the image bounds. */
export function crop(image: Image, rect: Rect): Image {
  const x = Math.max(0, Math.min(rect.x, image.width - 1));
  const y = Math.max(0, Math.min(rect.y, image.height - 1));
  const width = Math.max(1, Math.min(rect.x + rect.width, image.width) - x);
  const height = Math.max(1, Math.min(rect.y + rect.height, image.height) - y);
  const data = new Uint8Array(width * height * 4);
  for (let row = 0; row < height; row++) {
    const start = ((y + row) * image.width + x) * 4;
    data.set(image.data.subarray(start, start + width * 4), row * width * 4);
  }
  return { width, height, data };
}

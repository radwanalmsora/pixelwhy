import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { test } from 'node:test';
import { crop, decodePng, encodePng } from '../../src/core/png';
import { random } from '../helpers';

function randomImage(width: number, height: number, seed: number) {
  const rand = random(seed);
  const data = new Uint8Array(width * height * 4).map(() => Math.floor(rand() * 256));
  return { width, height, data };
}

test('encode then decode returns the same pixels', () => {
  const image = randomImage(37, 23, 1);
  const decoded = decodePng(encodePng(image));
  assert.equal(decoded.width, 37);
  assert.equal(decoded.height, 23);
  assert.deepEqual(decoded.data, image.data);
});

test('every PNG row filter decodes correctly', () => {
  const width = 9;
  const height = 6;
  const image = randomImage(width, height, 2);
  const stride = width * 4;
  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const filter = y % 5;
    raw[y * (stride + 1)] = filter;
    for (let x = 0; x < stride; x++) {
      const value = image.data[y * stride + x]!;
      const left = x >= 4 ? image.data[y * stride + x - 4]! : 0;
      const up = y > 0 ? image.data[(y - 1) * stride + x]! : 0;
      const upLeft = y > 0 && x >= 4 ? image.data[(y - 1) * stride + x - 4]! : 0;
      const predictor = [0, left, up, (left + up) >> 1, paeth(left, up, upLeft)][filter]!;
      raw[y * (stride + 1) + 1 + x] = (value - predictor) & 0xff;
    }
  }
  // Reuse the encoder's chunk framing by swapping the compressed data of a valid file.
  const template = encodePng(image);
  const idat = template.indexOf('IDAT') - 4;
  const length = template.readUInt32BE(idat);
  const before = template.subarray(0, idat);
  const after = template.subarray(idat + 12 + length);
  const compressed = deflateSync(raw);
  const chunk = Buffer.alloc(12 + compressed.length);
  chunk.writeUInt32BE(compressed.length, 0);
  chunk.write('IDAT', 4, 'ascii');
  compressed.copy(chunk, 8);
  const decoded = decodePng(Buffer.concat([before, chunk, after]));
  assert.deepEqual(decoded.data, image.data);
});

test('decoding rejects data that is not a PNG', () => {
  assert.throws(() => decodePng(Buffer.from('definitely not an image')), /Not a PNG/);
});

test('crop clips to the image and keeps pixel order', () => {
  const image = { width: 4, height: 3, data: new Uint8Array(48).map((_, i) => i) };
  const part = crop(image, { x: 2, y: 1, width: 10, height: 10 });
  assert.equal(part.width, 2);
  assert.equal(part.height, 2);
  assert.deepEqual([...part.data.subarray(0, 4)], [24, 25, 26, 27]);
});

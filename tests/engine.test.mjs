import test from 'node:test';
import assert from 'node:assert/strict';
import omggif from 'omggif';
import { createEncoder } from '../site/engine.mjs';

function image(width, height, pixel) {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba.set(pixel(i % width, Math.floor(i / width)), i * 4);
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}
async function encode(w, h, frames) {
  const enc = await createEncoder(w, h);
  for (const [pixels] of frames) enc.sample(pixels);
  enc.begin();
  for (const [pixels, delay] of frames) enc.add(pixels, delay);
  const bytes = enc.finish();
  assert.equal(bytes.length, enc.bytes);
  const reader = new omggif.GifReader(bytes);
  assert.equal(reader.width, w);
  assert.equal(reader.height, h);
  assert.equal(reader.loopCount(), 0);
  return reader;
}

test('repeated frames extend the delay and sparse deltas retain interior pixels', async () => {
  const a = image(19, 9, () => [11, 140, 230]);
  const b = a.slice();
  b.set([220, 100, 8], (19 * 3 + 4) * 4);
  b.set([220, 100, 8], (19 * 6 + 12) * 4);
  const r = await encode(19, 9, [[a, 11], [a, 12], [b, 13], [a, 14]]);
  assert.equal(r.numFrames(), 3);
  assert.equal(r.frameInfo(0).delay, 23);
  const info = r.frameInfo(1);
  assert.deepEqual([info.x, info.y, info.width, info.height, info.delay], [4, 3, 9, 4, 13]);
  const out = new Uint8Array(a.length);
  for (const [i, expected] of [a, b, a].entries()) {
    r.decodeAndBlitFrameRGBA(i, out);
    assert.deepEqual(out, expected);
  }
});

test('noise exercises code-width transitions and dictionary resets', async () => {
  let seed = 1441;
  const noise = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return [seed >>> 30 << 6, (seed >>> 24 & 7) * 32, (seed >>> 20 & 3) * 64];
  };
  const expected = image(427, 271, noise);
  const r = await encode(427, 271, [[expected, 6]]);
  const actual = new Uint8Array(expected.length);
  r.decodeAndBlitFrameRGBA(0, actual);
  const mismatch = actual.findIndex((v, i) => v !== expected[i]);
  assert.equal(mismatch, -1, 'First bad byte ' + mismatch);
  assert.ok(r.frameInfo(0).data_length > 65536);
});

test('rich gradients retain low mean color error', async () => {
  const source = image(256, 200, (x, y) => [x, y, (x + y) >> 1]);
  const r = await encode(256, 200, [[source, 7]]);
  const out = new Uint8Array(source.length);
  r.decodeAndBlitFrameRGBA(0, out);
  const mae = out.reduce((sum, v, i) => sum + Math.abs(v - source[i]), 0) / (256 * 200 * 3);
  assert.ok(mae < 6, 'Mean absolute error was ' + mae);
});

test('one pixel, exact color and little-endian delays', async () => {
  const source = image(1, 1, () => [255, 254, 245]);
  const r = await encode(1, 1, [[source, 260], [source, 40]]);
  assert.equal(r.frameInfo(0).delay, 300);
  const out = new Uint8Array(4);
  r.decodeAndBlitFrameRGBA(0, out);
  assert.deepEqual(out, source);
});

test('a brief cursor flash outside the palette samples remains visible', async () => {
  const enc = await createEncoder(7, 5);
  const pixels = image(7, 5, () => [255, 255, 255]);
  enc.sample(pixels);
  enc.begin();
  enc.add(pixels, 10);
  pixels.set([255, 0, 0], 24);
  enc.add(pixels, 10);
  const r = new omggif.GifReader(enc.finish());
  assert.equal(r.numFrames(), 2);
  const out = new Uint8Array(pixels.length);
  r.decodeAndBlitFrameRGBA(0, out);
  r.decodeAndBlitFrameRGBA(1, out);
  assert.deepEqual(out, pixels);
});

test('preserve low-contrast UI edges and the color of a toast outside the samples', async () => {
  const enc = await createEncoder(64, 32);
  const a = image(64, 32, (x, y) => y < 16
    ? (x < 32 ? [255, 255, 255] : [249, 250, 251])
    : (x < 32 ? [24, 24, 24] : [31, 31, 31]));
  const b = a.slice();
  for (let i = 0; i < 32; i++) b.set([22, 163, 74], i * 4);
  enc.sample(a);
  enc.begin();
  enc.add(a, 10);
  enc.add(b, 10);
  const r = new omggif.GifReader(enc.finish());
  const decoded = new Uint8Array(a.length);
  for (const [i, expected] of [a, b].entries()) {
    r.decodeAndBlitFrameRGBA(i, decoded);
    assert.equal(decoded.findIndex((v, j) => v !== expected[j]), -1, 'UI color changed');
  }
});

test('dimensions, byte counts and call order are checked', async () => {
  await assert.rejects(createEncoder(0, 1), RangeError);
  await assert.rejects(createEncoder(65536, 1), RangeError);
  const enc = await createEncoder(2, 2);
  assert.throws(() => enc.finish());
  assert.throws(() => enc.begin());
  assert.throws(() => enc.sample(new Uint8Array(15)), RangeError);
  enc.sample(new Uint8Array(16));
  enc.begin();
  assert.throws(() => enc.add(new Uint8Array(16), 0), RangeError);
  enc.add(new Uint8Array(16), 10);
  enc.finish();
  assert.throws(() => enc.finish());
});

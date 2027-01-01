import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { beforeEach, test } from 'node:test';

// These tests cover planning and control flow with a fake engine and canvas.
// They do not check real pixels, WebAssembly output or browser seeking.
const fakeEngine = `data:text/javascript,${encodeURIComponent(`
  export async function createEncoder(width, height) { return globalThis.fakeEncoder(width, height); }
`)}`;
registerHooks({
  resolve: (specifier, context, next) => specifier === './engine.mjs'
    ? { url: fakeEngine, shortCircuit: true }
    : next(specifier, context),
});

let encoders;
let bytesPerFrame;
globalThis.fakeEncoder = (width, height) => {
  const encoder = {
    width, height, delays: [], samples: 0, began: 0, bytes: 800,
    sample(rgba) {
      assert.equal(rgba.length, width * height * 4);
      assert.equal(this.began, 0);
      this.samples++;
    },
    begin() { this.began++; },
    add(rgba, delay) {
      assert.equal(this.began, 1);
      assert.ok(Number.isInteger(delay) && delay >= 2 && delay <= 65535);
      this.bytes += bytesPerFrame(width * height, this.delays.length);
      this.delays.push(delay);
    },
    finish() { return new Uint8Array(Math.ceil(this.bytes)); },
  };
  encoders.push(encoder);
  return encoder;
};

let fills;
globalThis.OffscreenCanvas = class {
  constructor(width, height) { Object.assign(this, { width, height }); }
  getContext() {
    const size = this.width * this.height * 4;
    return {
      save() {}, restore() {},
      fillRect(...rect) { fills.push({ rect, color: this.fillStyle }); },
      getImageData: () => ({ data: new Uint8ClampedArray(size) }),
    };
  }
};

const { exportGif, frameTiming } = await import('../site/export.mjs');

test('300 seeks at 15 fps each land in a different source frame', () => {
  const timing = frameTiming(20, 15);
  for (let i = 0; i < timing.frames; i++) assert.equal(Math.floor(timing.sample(i) * 15), i);
  assert.ok(frameTiming(.001, 24).sample(0) < .001);
});

test('playback and export use the same rounded GIF time boundaries', () => {
  const timing = frameTiming(1.1, 5);
  assert.equal(timing.frames, 6);
  assert.deepEqual(Array.from({ length: 7 }, (_, i) => timing.boundary(i)), [0, 18, 37, 55, 73, 92, 110]);
  for (let t = 0; t < 110; t++) {
    const index = timing.indexAt(t / 100);
    assert.ok(timing.boundary(index) <= t && t < timing.boundary(index + 1));
  }
});

function fakeSource(options = {}) {
  const source = {
    name: 'clip', width: 1920, height: 1080, duration: 60, times: [], active: 0, overlap: false,
    async draw(ctx, time) {
      source.overlap ||= source.active > 0;
      source.active++;
      source.times.push(time);
      await source.wait?.();
      source.active--;
    },
    ...options,
  };
  return source;
}

const sum = (values) => values.reduce((total, value) => total + value, 0);

beforeEach(() => {
  encoders = [];
  fills = [];
  bytesPerFrame = () => 100;
});

test('limits long clips to 20 seconds and 300 frames without changing speed', async () => {
  const source = fakeSource();
  const result = await exportGif(source, { start: 5, end: 50, width: 320, fps: 24, maxBytes: 0, mask: null });
  assert.deepEqual([result.frames, result.fps, result.width, result.height], [300, 15, 320, 180]);
  assert.equal(sum(encoders[0].delays), 2000);
  assert.equal(encoders[0].samples, 9);
  assert.ok(source.times.every((time) => time >= 5 && time < 25));
  assert.equal(source.overlap, false);
});

test('keeps total time exact when the frame interval is not a whole centisecond', async () => {
  const result = await exportGif(fakeSource(), { start: 0, end: 1.37, width: 160, fps: 24 });
  assert.equal(sum(encoders[0].delays), 137);
  assert.equal(result.frames, 33);
});

test('handles a trim shorter than one frame', async () => {
  const result = await exportGif(fakeSource(), { start: 1, end: 1.001, width: 160, fps: 5 });
  assert.equal(result.frames, 1);
  assert.deepEqual(encoders[0].delays, [2]);
});

test('does not upscale and caps portrait pixels', async () => {
  const small = await exportGif(fakeSource({ width: 120, height: 90 }), { end: 0.5, width: 640, fps: 10 });
  assert.deepEqual([small.width, small.height], [120, 90]);
  const tall = await exportGif(fakeSource({ width: 1440, height: 3200 }), { end: 0.2, width: 1280, fps: 5 });
  assert.ok(tall.width * tall.height <= 1280 * 960 + tall.width);
  assert.ok(Math.abs(tall.width / tall.height - 0.45) < 0.001);
});

test('covers the mask on every sampled and encoded frame', async () => {
  const source = fakeSource();
  await exportGif(source, { end: 1, width: 320, fps: 10, mask: { x: 0.101, y: 0.5, w: 0.2, h: 0.9 } });
  assert.equal(fills.length, source.times.length);
  assert.deepEqual(fills[0], { rect: [31, 89, 67, 92], color: '#16181b' });
  await assert.rejects(exportGif(source, { end: 1, mask: { x: NaN, y: 0, w: 1, h: 1 } }), RangeError);
});

test('shrinks gradually to fit the size limit and stops oversized attempts early', async () => {
  bytesPerFrame = (pixels, index) => pixels * (index ? 0.1 : 0.5);
  const maxBytes = 2_000_000;
  const progress = [];
  const result = await exportGif(fakeSource(), {
    end: 10, width: 1280, fps: 20, maxBytes, onProgress: (fraction) => progress.push(fraction),
  });
  assert.ok(result.blob.size <= maxBytes);
  assert.ok(result.blob.size > maxBytes * 0.6, `used only ${result.blob.size} bytes`);
  assert.ok(result.width > 300 && result.fps >= 9.9, `${result.width} px at ${result.fps} fps`);
  assert.ok(encoders.length > 1 && encoders.length <= 8);
  assert.ok(encoders[0].delays.length < 200);
  assert.equal(sum(encoders.at(-1).delays), 1000);
  assert.ok(progress.every((value, index) => !index || value >= progress[index - 1]));
  assert.equal(progress.at(-1), 1);
});

test('regains quality when only the start of the clip is expensive', async () => {
  bytesPerFrame = (pixels, index) => pixels * (index < 15 ? 0.3 : 0.0001);
  const maxBytes = 2_000_000;
  const result = await exportGif(fakeSource(), { end: 10, width: 1280, fps: 20, maxBytes });
  assert.ok(result.blob.size <= maxBytes);
  const firstFit = encoders.find((encoder) => encoder.bytes <= maxBytes);
  assert.ok(result.width > firstFit.width);
});

test('reports a clear error after trying the smallest output', async () => {
  bytesPerFrame = () => 50_000;
  await assert.rejects(exportGif(fakeSource(), { end: 10, width: 1280, fps: 20, maxBytes: 100_000 }), /cannot fit the size limit/);
  const last = encoders.at(-1);
  assert.equal(last.width, 160);
  assert.ok(encoders.length <= 8);
});

test('cancels during a stuck seek and does not overlap the next export', async () => {
  let release;
  const source = fakeSource({ wait: () => new Promise((resolve) => { release = resolve; }) });
  const controller = new AbortController();
  const canceled = exportGif(source, { end: 1, width: 160, fps: 5, signal: controller.signal });
  setTimeout(() => controller.abort(), 5);
  await assert.rejects(canceled, { name: 'AbortError' });
  assert.equal(source.active, 1);

  source.wait = undefined;
  const next = exportGif(source, { end: 1, width: 160, fps: 5 });
  setTimeout(() => release(), 5);
  assert.equal((await next).frames, 5);
  assert.equal(source.overlap, false);
});

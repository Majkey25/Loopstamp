import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import omggif from 'omggif';

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage();
  await page.route('**/*', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' });
    if (!['/engine.mjs', '/demo.mjs', '/engine.wasm'].includes(path)) return route.abort();
    return route.fulfill({ path: 'site' + path, contentType: path.endsWith('wasm') ? 'application/wasm' : 'text/javascript' });
  });
  await page.goto('https://loopstamp.test/');
  await mkdir('out', { recursive: true });
  const results = [];
  for (const width of [320, 640, 960]) {
    const counts = await page.evaluate(async w => {
      const { drawDemo } = await import('./demo.mjs');
      const { createEncoder } = await import('./engine.mjs');
      const h = Math.round(w * 9 / 16);
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext('2d', { willReadFrequently: true, alpha: false });
      const full = await createEncoder(w, h, { fullFrames: true });
      const delta = await createEncoder(w, h);
      const frame = i => {
        drawDemo(ctx, i / 10, w, h);
        return ctx.getImageData(0, 0, w, h).data;
      };
      for (const i of [0, 12, 25, 37, 49]) {
        const pixels = frame(i);
        full.sample(pixels);
        delta.sample(pixels);
      }
      full.begin();
      delta.begin();
      for (let i = 0; i < 50; i++) {
        const pixels = frame(i);
        full.add(pixels, 10);
        delta.add(pixels, 10);
      }
      const base64 = bytes => {
        let s = '';
        for (let j = 0; j < bytes.length; j += 32768) s += String.fromCharCode(...bytes.subarray(j, j + 32768));
        return btoa(s);
      };
      return { whole: base64(full.finish()), changed: base64(delta.finish()) };
    }, width);
    const full = Buffer.from(counts.whole, 'base64');
    const delta = Buffer.from(counts.changed, 'base64');
    const readers = [full, delta].map(bytes => new omggif.GifReader(bytes));
    const frames = readers.map(r => Buffer.alloc(r.width * r.height * 4));
    for (const r of readers) assert.equal(r.numFrames(), 50);
    for (let i = 0; i < 50; i++) {
      for (const [j, r] of readers.entries()) {
        assert.equal(r.frameInfo(i).delay, 10);
        r.decodeAndBlitFrameRGBA(i, frames[j]);
      }
      assert.ok(frames[0].equals(frames[1]), 'Pixels differ at frame ' + i);
    }
    const result = { width, height: readers[0].height, frames: 50, fps: 10, fullBytes: full.length,
      deltaBytes: delta.length, savingPercent: +(100 * (1 - delta.length / full.length)).toFixed(1) };
    results.push(result);
    console.log(result);
    await writeFile('out/ride-' + width + '.gif', delta);
  }
  await writeFile('out/measurements.json', JSON.stringify({ chromium: browser.version(), results }, null, 2) + '\n');
} finally { await browser.close(); }

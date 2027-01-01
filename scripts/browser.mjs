import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import omggif from 'omggif';

const offline = new URL('../out/Loopstamp.html', import.meta.url).href;
const url = process.argv[2] || offline;
const browser = await chromium.launch({ channel: 'chrome' });
await mkdir('out', { recursive: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(45000);
  const errors = [], requests = [];
  page.on('pageerror', err => { errors.push(err.message); console.error(err.message); });
  page.on('request', req => { if (/^https?:/.test(req.url())) requests.push([req.method(), req.url()]); });
  const click = id => page.locator('#' + id).click();
  const mode = async state => {
    await page.waitForFunction(state => document.querySelector('#app')?.dataset.mode === state ||
      !document.querySelector('#notice')?.hidden || !document.querySelector('#export-error')?.hidden, state);
    const actual = await page.locator('#app').getAttribute('data-mode');
    assert.equal(actual, state, await page.locator('#notice-text').textContent() + ' ' + await page.locator('#export-error').textContent());
  };
  const save = async name => {
    const [download] = await Promise.all([page.waitForEvent('download'), click('download')]);
    await download.saveAs('out/' + name);
    return readFile('out/' + name);
  };
  await page.goto(url);
  await mode('edit');
  await page.waitForFunction(() => document.getElementById('preview').width > 300);
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(600);
    const size = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight]);
    console.log('Layout', width, height, size);
    await page.screenshot({ path: 'out/' + (width === 390 ? 'mobile' : 'desktop') + '.png' });
    assert.ok(size[0] <= width);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('input[name="limit"][value="1"]').check();
  await click('export');
  await mode('result');
  const bytes = await save('download.gif');
  assert.ok(bytes.length <= 1048576);
  const gif = new omggif.GifReader(bytes);
  console.log('Demo export', gif.width, gif.height, gif.numFrames(), bytes.length);
  assert.ok(gif.numFrames() > 5);
  await page.screenshot({ path: 'out/result.png' });
  await click('edit-again');
  await mode('edit');
  await click('mark-in');
  await click('draw-cover');
  const bounds = await page.locator('#draw-layer').boundingBox();
  await page.mouse.move(bounds.x + bounds.width * .3, bounds.y + bounds.height * .25);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * .7, bounds.y + bounds.height * .8, { steps: 4 });
  await page.mouse.up();
  await page.locator('#clear-cover').waitFor({ state: 'visible' });
  await click('export');
  await mode('result');
  const covered = new omggif.GifReader(await save('cover.gif'));
  const pixels = Buffer.alloc(4 * covered.width * covered.height);
  let length = 0;
  for (let i = 0; i < covered.numFrames(); i++) {
    covered.decodeAndBlitFrameRGBA(i, pixels);
    const j = 4 * (Math.floor(covered.height / 2) * covered.width + Math.floor(covered.width / 2));
    assert.ok(pixels[j] < 55 && pixels[j+1] < 55 && pixels[j+2] < 55 && pixels[j+3] === 255);
    length += covered.frameInfo(i).delay;
  }
  assert.ok(length > 200 && length < 400, 'Trim length was ' + length);
  console.log('Decoded solid cover and trim', length, 'centiseconds');
  await click('edit-again');
  await click('clear-cover');
  await click('reset-range');
  await page.locator('#width').fill('1280');
  await page.locator('#width').press('Tab');
  await page.locator('#fps').fill('24');
  await page.locator('#fps').press('Tab');
  await page.locator('input[name="limit"][value="1"]').check();
  await click('export');
  await click('cancel');
  await page.locator('#app[data-mode="edit"]').waitFor();
  await click('export');
  await mode('result');
  const fittedBytes = await save('fit.gif');
  const fitted = new omggif.GifReader(fittedBytes);
  assert.ok(fittedBytes.length <= 1048576);
  assert.ok(fitted.width < 1280 || fitted.numFrames() < 120, 'Expected a smaller output');
  console.log('Fitted 1280 px at 24 fps to', fitted.width, fitted.height, fitted.numFrames(), fittedBytes.length);
  await click('edit-again');

  // Exercise an actual MediaRecorder and video decoder. Only the picker is
  // replaced. The test records an animated canvas and has no access to the desktop.
  await page.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 320, height: 180 });
    const ctx = canvas.getContext('2d');
    let t = 0;
    function draw() {
      ctx.fillStyle = '#f9f8f2'; ctx.fillRect(0, 0, 320, 180);
      ctx.fillStyle = '#274cb5'; ctx.fillRect(t++ * 5 % 280, 50, 40, 60);
    }
    draw();
    const timer = setInterval(draw, 40);
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { configurable: true, value: async options => {
      if (options.audio) throw new Error('Requested audio');
      window.testStream = canvas.captureStream(24);
      return window.testStream;
    }});
    window.endTest = () => clearInterval(timer);
    const original = URL.createObjectURL.bind(URL);
    URL.createObjectURL = blob => {
      if (blob.type.startsWith('video/')) window.testClip = blob;
      return original(blob);
    };
  });
  await click('record');
  await mode('recording');
  await page.waitForTimeout(1500);
  await click('stop');
  await mode('edit');
  const ended = await page.evaluate(() => {
    window.endTest();
    return window.testStream.getTracks().every(track => track.readyState === 'ended');
  });
  assert.equal(ended, true);
  await click('export');
  await mode('result');
  const video = new omggif.GifReader(await save('recording.gif'));
  assert.ok(video.numFrames() >= 3, 'Recording is frozen');
  console.log('Canvas recording', video.width, video.height, video.numFrames());
  await click('edit-again');
  await click('restore');
  await page.evaluate(() => {
    const drop = new DataTransfer();
    drop.items.add(new File([window.testClip], 'sample.webm', { type: window.testClip.type }));
    const input = document.getElementById('file');
    input.files = drop.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForFunction(() => document.getElementById('clip-name').textContent.includes('sample'));
  await mode('edit');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await click('export');
  await mode('result');
  const imported = new omggif.GifReader(await save('imported.gif'));
  assert.ok(imported.numFrames() >= 3, 'Imported video is frozen');
  await page.locator('#result-still').waitFor();
  const previous = await page.locator('#download').getAttribute('href');
  await page.evaluate(() => {
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { value: async () => {
      throw new DOMException('Test denial', 'NotAllowedError');
    } });
  });
  await click('record');
  await page.locator('#notice').waitFor();
  await mode('result');
  assert.equal(await page.locator('#download').getAttribute('href'), previous);
  await click('notice-close');
  await click('edit-again');
  await click('draw-cover');
  await page.locator('#draw-layer').press('Enter');
  await page.evaluate(() => {
    HTMLImageElement.prototype.decode = async () => { throw new Error('Simulate decode failure'); };
  });
  await click('export');
  await page.locator('#notice').waitFor();
  await mode('result');
  assert.equal(await page.locator('#result-still').isHidden(), true);
  assert.equal(await page.locator('#result-still').evaluate(canvas => canvas.width), 0);
  assert.equal(await page.locator('#result-image').isHidden(), true);
  console.log('PASS picker cancellation and failed decode cannot redisplay an old still');
  assert.deepEqual(errors, []);
  assert.ok(requests.every(([method, path]) => method === 'GET' && path.startsWith(new URL('.', url).href)));
  if (url === offline) assert.deepEqual(requests, []);
  console.log('PASS imported video, download and local-only processing', requests.length, 'HTTP requests');
} finally { await browser.close(); }

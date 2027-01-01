import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { demoSource, openVideo, recordScreen } from '../site/media.mjs';

// These mocks cover control flow only. Codecs, real seeks and the screen picker need a browser.

let media;
let videos;
let recorder;
let liveUrls;

class FakeVideo extends EventTarget {
  readyState = 0;
  seeking = false;
  error = null;
  seeks = [];
  #time = 0;
  constructor() {
    super();
    Object.assign(this, { duration: media.duration, videoWidth: media.width, videoHeight: media.height });
    videos.push(this);
  }
  seekable = { length: 1, start: () => media.start };
  buffered = { length: 1, end: () => media.end };
  set src(_url) {
    queueMicrotask(() => {
      if (media.errorCode) this.error = { code: media.errorCode };
      else this.readyState = 2;
      this.dispatchEvent(new Event(media.errorCode ? 'error' : 'loadedmetadata'));
    });
  }
  get currentTime() {
    return this.#time;
  }
  set currentTime(time) {
    this.seeks.push(time);
    this.seeking = true;
    queueMicrotask(() => {
      if (time > media.end) this.duration = media.end;
      this.#time = Math.min(time, media.end);
      this.seeking = false;
      this.dispatchEvent(new Event('seeked'));
    });
  }
  removeAttribute() {}
  load() {}
}

class FakeRecorder extends EventTarget {
  static isTypeSupported = (type) => type === 'video/webm';
  state = 'inactive';
  constructor(_stream, { mimeType }) {
    super();
    this.mimeType = mimeType;
    recorder = this;
  }
  start() {
    if (media.startError) throw media.startError;
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
    queueMicrotask(() => {
      this.dispatchEvent(Object.assign(new Event('dataavailable'), { data: new Blob([media.data]) }));
      this.dispatchEvent(new Event('stop'));
    });
  }
}

function fakeStream() {
  const track = Object.assign(new EventTarget(), { live: true, stop: () => (track.live = false) });
  return { track, getTracks: () => [track] };
}

function grant(getDisplayMedia) {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { mediaDevices: { getDisplayMedia } },
  });
}

const fakeContext = () => ({ clearRect: mock.fn(), drawImage: mock.fn() });

beforeEach(() => {
  media = { duration: 4, start: 0, end: 4, width: 640, height: 360, data: 'frames' };
  videos = [];
  liveUrls = new Set();
  globalThis.window = new EventTarget();
  globalThis.document = { createElement: () => new FakeVideo() };
  globalThis.MediaRecorder = FakeRecorder;
  URL.createObjectURL = () => {
    const url = `blob:${liveUrls.size}`;
    liveUrls.add(url);
    return url;
  };
  URL.revokeObjectURL = (url) => liveUrls.delete(url);
});

test('the demo source matches the contract', () => {
  const { name, width, height, duration } = demoSource();
  assert.deepEqual({ name, width, height, duration }, { name: 'Coast ride', width: 1280, height: 720, duration: 5 });
});

test('a rounded output height leaves no one-pixel border', async () => {
  Object.assign(media, { width: 1920, height: 1040 });
  const source = await openVideo(new File(['x'], 'window.webm'));
  const ctx = fakeContext();
  await source.draw(ctx, 0.1, 1280, 693);
  assert.deepEqual(ctx.drawImage.mock.calls[0].arguments, [videos[0], 0, 0, 1280, 693]);
  source.dispose();
});

test('a change of recording aspect ratio adds bars without stretching', async () => {
  const source = await openVideo(new File(['x'], 'resized.webm'));
  Object.assign(videos[0], { videoWidth: 500, videoHeight: 500 });
  const ctx = fakeContext();
  await source.draw(ctx, 0.1, 320, 180);
  assert.deepEqual(ctx.drawImage.mock.calls[0].arguments, [videos[0], 70, 0, 180, 180]);
  source.dispose();
});

test('a file draws at the requested time and stays inside the clip', async () => {
  Object.assign(media, { start: 1, end: 4 });
  const source = await openVideo(new File(['x'], 'my.trip.mp4'));
  assert.equal(source.name, 'my.trip');
  assert.equal(source.duration, 3);
  const ctx = fakeContext();
  await source.draw(ctx, 1.5, 320, 180);
  assert.equal(videos[0].currentTime, 2.5);
  await source.draw(ctx, 99, 320, 180);
  assert.equal(videos[0].currentTime, 3.999);
  await source.draw(ctx, -1, 320, 180);
  assert.equal(videos[0].currentTime, 1);
  assert.deepEqual(ctx.drawImage.mock.calls[0].arguments, [videos[0], 0, 0, 320, 180]);

  source.dispose();
  assert.equal(liveUrls.size, 0);
  await assert.rejects(source.draw(ctx, 0, 320, 180), { name: 'AbortError' });
});

test('a missing duration is found by a seek past the end', async () => {
  for (const duration of [Infinity, NaN]) {
    media.duration = duration;
    assert.equal((await openVideo(new File(['x'], 'a.webm'))).duration, 4);
  }
});

test('unusable files explain the problem and release their URL', async () => {
  await assert.rejects(openVideo(new File([], 'a.mp4')), /empty/);
  media.errorCode = 4;
  await assert.rejects(openVideo(new File(['x'], 'a.avi')), /cannot open/);
  media.errorCode = 0;
  media.width = 0;
  await assert.rejects(openVideo(new File(['x'], 'a.m4a')), /no video/);
  assert.equal(liveUrls.size, 0);
});

test('a recording uses measured time, video only, and stops its tracks', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  Object.assign(media, { duration: Infinity, end: 2 });
  const stream = fakeStream();
  const getDisplayMedia = mock.fn(async () => stream);
  grant(getDisplayMedia);
  const ticks = [];
  const pending = recordScreen({ onTick: (seconds) => ticks.push(seconds) });
  assert.equal(getDisplayMedia.mock.callCount(), 1, 'the picker opens inside the user gesture');
  const { stop, result } = await pending;
  assert.equal(getDisplayMedia.mock.calls[0].arguments[0].audio, false);

  now = 3000;
  t.mock.timers.tick(250);
  assert.deepEqual(ticks, [3]);
  stop();
  stop();
  assert.equal(stream.track.live, false);
  const source = await result;
  assert.equal(source.duration, 3);
  await source.draw(fakeContext(), 2.9, 10, 10);
  assert.equal(videos[0].currentTime, 1.999, 'the last frame holds');
  // The page listener belongs to the recording, not to the finished source.
  window.dispatchEvent(new Event('pagehide'));
  await source.draw(fakeContext(), 1, 10, 10);
});

test('a recording stops by itself at 20 seconds', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const stream = fakeStream();
  grant(async () => stream);
  const { result } = await recordScreen();
  now = 20_700;
  t.mock.timers.tick(250);
  assert.equal(stream.track.live, false);
  assert.equal((await result).duration, 20);
});

test('ending the share from the browser keeps the recording', async () => {
  const stream = fakeStream();
  grant(async () => stream);
  const { result } = await recordScreen();
  await new Promise((done) => setTimeout(done, 5));
  stream.track.dispatchEvent(new Event('ended'));
  assert.equal((await result).name, 'Screen recording');
});

test('failed recordings reject and leave no live track', async () => {
  const cases = [
    [() => recorder.dispatchEvent(Object.assign(new Event('error'), { error: new Error('x') })), /recording failed/],
    [() => window.dispatchEvent(new Event('pagehide')), { name: 'AbortError' }],
    [(stop) => ((media.data = ''), stop()), /Nothing was recorded/],
  ];
  for (const [trigger, expected] of cases) {
    const stream = fakeStream();
    grant(async () => stream);
    const { stop, result } = await recordScreen();
    trigger(stop);
    assert.equal(stream.track.live, false);
    await assert.rejects(result, expected);
  }
  assert.equal(liveUrls.size, 0);
});

test('a refused, late or unusable grant leaves no live track', async () => {
  grant(async () => {
    throw new DOMException('denied', 'NotAllowedError');
  });
  await assert.rejects(recordScreen(), { name: 'NotAllowedError', message: /cancelled or blocked/ });

  const late = fakeStream();
  let allow;
  grant(() => new Promise((resolve) => (allow = resolve)));
  const pending = recordScreen();
  window.dispatchEvent(new Event('pagehide'));
  allow(late);
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(late.track.live, false);

  const unusable = fakeStream();
  grant(async () => unusable);
  media.startError = new Error('x');
  await assert.rejects(recordScreen(), /could not start/);
  assert.equal(unusable.track.live, false);
});

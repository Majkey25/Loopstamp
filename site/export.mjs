import { createEncoder } from './engine.mjs';

const MAX_SECONDS = 20;
const MAX_FRAMES = 300;
const MIN_FPS = 5;
const MAX_FPS = 24;
const MIN_WIDTH = 160;
const MAX_WIDTH = 1280;
// Keeps landscape sources up to 4:3 at full width. Taller sources get narrower.
const MAX_FRAME_PIXELS = 1280 * 960;
const MASK_COLOR = '#16181b';

const MAX_ATTEMPTS = 8;
// Above this rate, a smaller GIF gives up frames and width together. Below it, width goes first.
const COMFORT_FPS = 10;
// Smaller images compress worse, so bytes fall more slowly than pixel count: bytes ~ width^(1/0.6).
const WIDTH_EXPONENT = 0.6;
// A retry that lands below this share of the limit was cut too far and gets one larger try.
const REFINE_BELOW = 0.6;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// Exports from one source share this queue. A canceled export can leave a seek in flight.
const drawQueues = new WeakMap();

// GIF delays are whole centiseconds. Use the same boundaries in the editor
// and the encoder, even when the frame rate does not divide the selection.
export function frameTiming(seconds, fps) {
  const duration = Math.max(2, Math.round(seconds * 100));
  const frames = clamp(Math.round(duration / 100 * fps), 1, Math.min(MAX_FRAMES, Math.floor(duration / 2)));
  const boundary = index => Math.round(index * duration / frames);
  const indexAt = elapsed => {
    const ticks = Math.floor(elapsed * 100 + 1e-6);
    let index = clamp(Math.floor(ticks * frames / duration), 0, frames - 1);
    if (index + 1 < frames && boundary(index + 1) <= ticks) index++;
    return index;
  };
  // Seek inside each interval. Seeking to a rounded boundary can return
  // the previous video frame and skip the next one at the same frame rate.
  const sample = index => Math.min(seconds - Math.min(0.001, seconds / 2),
    (boundary(index) + boundary(index + 1)) / 200);
  return { frames, boundary, indexAt, sample };
}

/**
 * Renders a trimmed clip to a GIF. Limits are applied silently, so read the
 * returned width, height, fps and frames for what was produced.
 * Rejects with an AbortError when canceled and never resolves above maxBytes.
 */
export async function exportGif(source, {
  start = 0, end = source.duration, width = MAX_WIDTH, fps = 12,
  maxBytes = 0, mask = null, signal, onProgress,
} = {}) {
  throwIfAborted(signal);
  const clip = readClip(source, start, end);
  const maskRect = readMask(mask);
  if (!Number.isFinite(width) || !Number.isFinite(fps)) throw new RangeError('Width and frame rate must be numbers.');
  if (!Number.isFinite(maxBytes) || maxBytes < 0) throw new RangeError('The size limit must be zero or more bytes.');

  const makePlan = (planWidth, planFps) => ({
    width: planWidth,
    height: Math.max(1, Math.round(planWidth * source.height / source.width)),
    fps: planFps,
    ...frameTiming(clip.seconds, planFps),
  });
  const firstWidth = Math.max(1, Math.floor(Math.min(
    clamp(width, MIN_WIDTH, MAX_WIDTH),
    source.width,
    Math.sqrt(MAX_FRAME_PIXELS * source.width / source.height),
  )));
  const firstFps = Math.min(clamp(fps, MIN_FPS, MAX_FPS), MAX_FRAMES * 100 / clip.centiseconds);
  const smallest = makePlan(Math.min(MIN_WIDTH, firstWidth), MIN_FPS);

  // Retries fill what is left of the bar, so progress never moves backward.
  let progress = 0;
  const reporter = () => {
    const base = progress;
    return (fraction, message) => {
      progress = Math.max(progress, base + (0.99 - base) * fraction);
      onProgress?.(progress, message);
    };
  };

  let plan = makePlan(firstWidth, firstFps);
  let best = null;
  let tooLarge = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const result = await encode(source, clip, plan, maskRect, maxBytes, signal, reporter(), attempt > 0);
    if (result.gif) {
      const refining = best !== null;
      best = { plan, gif: result.gif };
      if (refining || !tooLarge || result.gif.length >= maxBytes * REFINE_BELOW) break;
      plan = makePlan(Math.round(Math.sqrt(plan.width * tooLarge.width)), Math.sqrt(plan.fps * tooLarge.fps));
      if (samePlan(plan, best.plan) || samePlan(plan, tooLarge)) break;
      continue;
    }
    if (best || samePlan(plan, smallest)) break;
    tooLarge = plan;
    const target = maxBytes * (0.95 - 0.03 * attempt);
    plan = shrink(plan, result, target, smallest, makePlan);
    // The last attempt uses the floor, so a failure means that the clip really cannot fit.
    if (attempt === MAX_ATTEMPTS - 2 || samePlan(plan, tooLarge)) plan = smallest;
  }

  if (!best) {
    throw new Error(`This clip cannot fit the size limit, even at ${smallest.width} px wide and ${MIN_FPS} fps. Shorten the clip or raise the limit.`);
  }
  throwIfAborted(signal);
  onProgress?.(1, 'GIF ready');
  return {
    blob: new Blob([best.gif], { type: 'image/gif' }),
    width: best.plan.width,
    height: best.plan.height,
    fps: Number((best.plan.frames * 100 / clip.centiseconds).toFixed(2)),
    frames: best.plan.frames,
  };
}

/** Returns { gif } or, as soon as the output passes maxBytes, { keyBytes, bytes, done }. */
async function encode(source, clip, plan, mask, maxBytes, signal, report, isRetry) {
  const { width, height, frames } = plan;
  const ctx = createContext(width, height);
  const { boundary } = plan;
  const readFrame = async (index) => {
    await drawFrame(source, ctx, clip.start + plan.sample(index), width, height, signal);
    if (mask) coverMask(ctx, mask, width, height);
    return ctx.getImageData(0, 0, width, height).data;
  };

  const encoder = await createEncoder(width, height);
  const sampleCount = Math.min(frames, clamp(Math.ceil(clip.centiseconds / 200), 5, 9));
  const steps = sampleCount + frames;
  for (let i = 0; i < sampleCount; i++) {
    report(i / steps, 'Choosing colors');
    encoder.sample(await readFrame(sampleCount === 1 ? 0 : Math.round(i * (frames - 1) / (sampleCount - 1))));
    await yieldToPage(signal);
  }
  encoder.begin();
  await yieldToPage(signal);

  let keyBytes = 0;
  for (let i = 0; i < frames; i++) {
    report((sampleCount + i) / steps, `${isRetry ? `Fitting the size limit at ${width} px` : 'Encoding'}: frame ${i + 1} of ${frames}`);
    encoder.add(await readFrame(i), boundary(i + 1) - boundary(i));
    const bytes = encoder.bytes;
    if (i === 0) keyBytes = bytes;
    if (maxBytes && bytes > maxBytes) return { keyBytes, bytes, done: i + 1 };
    await yieldToPage(signal);
  }
  const gif = encoder.finish();
  return maxBytes && gif.length > maxBytes ? { keyBytes, bytes: gif.length, done: frames } : { gif };
}

/** Predicts a fitting plan from the cost of the first frame and the average later frame. */
function shrink(plan, { keyBytes, bytes, done }, target, smallest, makePlan) {
  const frameBytes = done > 1 ? Math.max(0, bytes - keyBytes) / (done - 1) : 0;
  const estimate = (frames) => keyBytes + frameBytes * (frames - 1);
  const total = estimate(plan.frames);
  // Dropping frames only helps with the share of bytes that later frames cost.
  const laterShare = 1 - keyBytes / total;
  let fps = Math.min(plan.fps, Math.max(COMFORT_FPS, plan.fps * (target / total) ** (laterShare / 2)));
  const scale = Math.min(1, (target / estimate(makePlan(plan.width, fps).frames)) ** WIDTH_EXPONENT);
  const width = Math.max(smallest.width, Math.floor(plan.width * scale));
  if (width === smallest.width && frameBytes > 0) {
    const room = target / (width / plan.width) ** (1 / WIDTH_EXPONENT);
    const frames = (room - keyBytes) / frameBytes + 1;
    fps = clamp(plan.fps * frames / plan.frames, MIN_FPS, fps);
  }
  return makePlan(width, fps);
}

function samePlan(a, b) {
  return a.width === b.width && a.frames === b.frames;
}

function readClip(source, start, end) {
  if (!(source.width > 0) || !(source.height > 0)) throw new RangeError('The source has no picture.');
  // Some recordings report an infinite duration. Trust the trim in that case.
  const limit = Number.isFinite(source.duration) ? source.duration : Infinity;
  const from = Math.max(0, start);
  const to = Math.min(end, limit, from + MAX_SECONDS);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) throw new RangeError('The trim must end after it starts.');
  return { start: from, seconds: to - from, centiseconds: Math.max(2, Math.round((to - from) * 100)) };
}

function readMask(mask) {
  if (!mask) return null;
  const { x, y, w, h } = mask;
  // Fail instead of exporting content that the user meant to hide.
  if (![x, y, w, h].every(Number.isFinite)) throw new RangeError('The mask position is not valid.');
  const rect = { left: clamp(x, 0, 1), top: clamp(y, 0, 1), right: clamp(x + w, 0, 1), bottom: clamp(y + h, 0, 1) };
  return rect.right > rect.left && rect.bottom > rect.top ? rect : null;
}

function coverMask(ctx, { left, top, right, bottom }, width, height) {
  // One extra pixel on each side hides content that scaling blends across the edge.
  const x = Math.floor(left * width) - 1;
  const y = Math.floor(top * height) - 1;
  ctx.fillStyle = MASK_COLOR;
  ctx.fillRect(x, y, Math.ceil(right * width) + 1 - x, Math.ceil(bottom * height) + 1 - y);
}

function createContext(width, height) {
  const canvas = typeof OffscreenCanvas === 'function'
    ? new OffscreenCanvas(width, height)
    : Object.assign(document.createElement('canvas'), { width, height });
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  if (!ctx) throw new Error('The browser could not create a canvas for the export.');
  return ctx;
}

async function drawFrame(source, ctx, time, width, height, signal) {
  const previous = drawQueues.get(source) ?? Promise.resolve();
  const drawing = previous.then(() => {
    throwIfAborted(signal);
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    return source.draw(ctx, time, width, height);
  });
  drawQueues.set(source, drawing.then(() => {}, () => {}));
  await abortable(drawing, signal);
  ctx.restore();
}

function abortable(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const cancel = () => reject(abortError());
    signal.addEventListener('abort', cancel, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
    if (signal.aborted) cancel();
  });
}

// Lets input and painting run. Browsers slow timers in background tabs, but not messages.
async function yieldToPage(signal) {
  await new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
  throwIfAborted(signal);
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError();
}

function abortError() {
  return new DOMException('Export canceled.', 'AbortError');
}

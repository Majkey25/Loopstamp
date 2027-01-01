import { drawDemo } from './demo.mjs';

/**
 * A clip that the editor can sample at any time.
 * @typedef {object} Source
 * @property {string} name
 * @property {number} width
 * @property {number} height
 * @property {number} duration Seconds.
 * @property {(ctx: CanvasRenderingContext2D, timeSeconds: number, width: number, height: number) => Promise<void>} draw
 *   Fills the given size. Callers must wait for one draw before they start the next.
 * @property {() => void} dispose
 */

const MAX_RECORDING_SECONDS = 20;
const TICK_MS = 250;
const MEDIA_TIMEOUT_MS = 15_000;
const DURATION_TIMEOUT_MS = 5_000;
const RECORDER_STOP_TIMEOUT_MS = 5_000;
const RECORDING_BITS_PER_SECOND = 12_000_000;
// VP8 comes first because it keeps up with large screens better than VP9.
const RECORDING_TYPES = ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm', 'video/mp4'];
const VIDEO_EVENTS = ['loadedmetadata', 'loadeddata', 'canplay', 'durationchange', 'seeked', 'error'];

/** @returns {Source} */
export function demoSource() {
  return {
    name: 'Coast ride',
    width: 1280,
    height: 720,
    duration: 5,
    async draw(ctx, timeSeconds, width, height) {
      drawDemo(ctx, timeSeconds, width, height);
    },
    dispose() {},
  };
}

/**
 * Opens a video file chosen by the user. The file stays on the device.
 * @param {File} file
 * @returns {Promise<Source>}
 */
export async function openVideo(file) {
  if (!(file instanceof Blob)) throw new Error('Choose a video file to open.');
  if (!file.size) throw new Error('This file is empty. Choose another video.');
  const name = file.name?.replace(/\.[^.]+$/, '') || 'Video';
  return videoSource(file, name);
}

/**
 * Asks for a screen, window or tab and records it without audio for up to 20 seconds.
 * Call it directly from a click handler, because the browser requires a user gesture.
 * Rejects with a NotAllowedError when the user cancels the picker or access is blocked.
 * @param {{ onTick?: (seconds: number) => void }} [options]
 * @returns {Promise<{ stop: () => void, result: Promise<Source> }>}
 */
export async function recordScreen({ onTick = () => {} } = {}) {
  if (!navigator.mediaDevices?.getDisplayMedia || !globalThis.MediaRecorder) {
    throw new Error('This browser cannot record the screen. Open a video file instead.');
  }
  const page = new AbortController();
  const leave = () => page.abort();
  const forget = () => window.removeEventListener('pagehide', leave);
  window.addEventListener('pagehide', leave);

  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 30, max: 30 } },
      audio: false,
    });
    // The page can go away while the picker is open.
    if (page.signal.aborted) throw cancelled();
    const recording = startRecording(stream, onTick, page.signal);
    recording.result.then(forget, forget);
    return recording;
  } catch (error) {
    forget();
    stopTracks(stream);
    throw startError(error);
  }
}

function startRecording(stream, onTick, signal) {
  const mimeType = RECORDING_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: RECORDING_BITS_PER_SECOND });
  const chunks = [];
  let startedAt = 0;
  let seconds = 0;
  let finished = false;
  let ticker;
  let watchdog;
  let resolve;
  let reject;
  const captured = new Promise((...settle) => ([resolve, reject] = settle));
  const elapsed = () => Math.min((performance.now() - startedAt) / 1000, MAX_RECORDING_SECONDS);

  const stop = () => {
    if (finished) return;
    finished = true;
    seconds = elapsed();
    clearInterval(ticker);
    watchdog = setTimeout(
      () => reject(new Error('The browser did not finish the recording. Try again.')),
      RECORDER_STOP_TIMEOUT_MS,
    );
    try {
      if (recorder.state !== 'inactive') recorder.stop();
    } finally {
      stopTracks(stream);
    }
  };

  recorder.addEventListener('dataavailable', ({ data }) => {
    if (data.size) chunks.push(data);
  });
  recorder.addEventListener('stop', () => {
    stop();
    resolve(new Blob(chunks, { type: recorder.mimeType }));
  });
  recorder.addEventListener('error', ({ error }) => {
    reject(new Error('The screen recording failed. Try again.', { cause: error }));
    stop();
  });
  signal.addEventListener('abort', () => {
    reject(cancelled());
    stop();
  });
  // Fires when the user ends sharing from the browser or closes the shared window.
  for (const track of stream.getTracks()) track.addEventListener('ended', stop);

  recorder.start();
  startedAt = performance.now();
  ticker = setInterval(() => {
    const now = elapsed();
    if (now >= MAX_RECORDING_SECONDS) stop();
    onTick(now);
  }, TICK_MS);

  const result = captured
    .then((blob) => {
      if (!blob.size) throw new Error('Nothing was recorded. Share for at least a second before you stop.');
      return videoSource(blob, 'Screen recording', { seconds, signal });
    })
    .finally(() => clearTimeout(watchdog));
  // The caller may attach its own handler later. This prevents an early unhandled rejection.
  result.catch(() => {});
  return { stop, result };
}

/**
 * @param {Blob} blob
 * @param {string} name
 * @param {{ seconds?: number, signal?: AbortSignal }} [recording] Measured length, and a signal that cancels loading.
 * @returns {Promise<Source>}
 */
async function videoSource(blob, name, { seconds, signal } = {}) {
  if (signal?.aborted) throw cancelled();
  const video = document.createElement('video');
  const url = URL.createObjectURL(blob);
  const closed = new AbortController();
  const dispose = () => {
    if (closed.signal.aborted) return;
    closed.abort();
    signal?.removeEventListener('abort', dispose);
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  };
  signal?.addEventListener('abort', dispose);

  const seek = async (time) => {
    if (video.currentTime !== time) video.currentTime = time;
    await until(video, () => !video.seeking && video.readyState >= 2, closed.signal);
  };

  try {
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.src = url;
    await until(video, () => video.readyState >= 1, closed.signal);

    const start = video.seekable.length ? video.seekable.start(0) : 0;
    const end = (await findEnd(video, closed.signal)) ?? start + (seconds ?? 0);
    // A still screen produces no new frames, so a recorded file can end early.
    // The measured time is correct. The last frame holds until then.
    const duration = seconds ?? end - start;
    if (!(duration > 0)) throw new Error('This video has no readable length. Try another file.');

    // Read the size at the first frame, because a recorded window can change size.
    await seek(start);
    const { videoWidth: width, videoHeight: height } = video;
    if (!width || !height) {
      throw new Error('This browser found no video it can show in this file. Try MP4 (H.264) or WebM.');
    }
    const last = Math.max(start, end - 0.001);
    signal?.removeEventListener('abort', dispose);

    return {
      name,
      width,
      height,
      duration,
      async draw(ctx, timeSeconds, drawWidth, drawHeight) {
        await seek(Math.min(start + Math.max(0, timeSeconds || 0), last));
        // Transparent video must not show the previous frame.
        ctx.clearRect(0, 0, drawWidth, drawHeight);
        if (video.videoWidth * height === video.videoHeight * width) {
          ctx.drawImage(video, 0, 0, drawWidth, drawHeight);
          return;
        }
        const scale = Math.min(drawWidth / video.videoWidth, drawHeight / video.videoHeight);
        const w = Math.round(video.videoWidth * scale);
        const h = Math.round(video.videoHeight * scale);
        ctx.drawImage(video, Math.floor((drawWidth - w) / 2), Math.floor((drawHeight - h) / 2), w, h);
      },
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

/** Recorded WebM files often have no duration. A seek past the end makes the browser find it. */
async function findEnd(video, signal) {
  const known = () => Number.isFinite(video.duration);
  if (!known()) {
    video.currentTime = Number.MAX_SAFE_INTEGER;
    try {
      await until(video, known, signal, DURATION_TIMEOUT_MS);
    } catch (error) {
      if (signal.aborted || video.error) throw error;
      const { buffered } = video;
      return buffered.length ? buffered.end(buffered.length - 1) : undefined;
    }
  }
  return video.duration;
}

/** Waits until `ready` is true. Rejects on a media error, an abort or a timeout. */
function until(video, ready, signal, timeoutMs = MEDIA_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const listeners = new AbortController();
    const settle = (callback, value) => {
      clearTimeout(timer);
      listeners.abort();
      callback(value);
    };
    const check = () => {
      if (signal.aborted) settle(reject, cancelled());
      else if (video.error) settle(reject, videoError(video.error));
      else if (ready()) settle(resolve);
    };
    const timer = setTimeout(
      () => settle(reject, new Error('The video took too long to respond. Try a shorter or smaller file.')),
      timeoutMs,
    );
    for (const type of VIDEO_EVENTS) video.addEventListener(type, check, { signal: listeners.signal });
    signal.addEventListener('abort', check, { signal: listeners.signal });
    check();
  });
}

function stopTracks(stream) {
  for (const track of stream?.getTracks() ?? []) track.stop();
}

function cancelled() {
  return new DOMException('The video was closed.', 'AbortError');
}

function videoError(error) {
  const unsupported = error.code === 4; // MEDIA_ERR_SRC_NOT_SUPPORTED
  return new Error(
    unsupported
      ? 'This browser cannot open this video. Try MP4 (H.264) or WebM.'
      : 'The video could not be read. The file may be damaged or may have moved.',
    { cause: error },
  );
}

function startError(error) {
  if (error.name === 'AbortError') return error;
  if (error.name === 'NotAllowedError') {
    return new DOMException('Screen sharing was cancelled or blocked. Choose a screen, window or tab to record.', error.name);
  }
  return new Error('Screen recording could not start. Check the screen recording permission and try again.', {
    cause: error,
  });
}

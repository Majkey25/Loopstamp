import { demoSource, openVideo, recordScreen } from './media.mjs';
import { exportGif, frameTiming } from './export.mjs';

const MiB = 1024 * 1024;
const MAX_SECONDS = 20;
const MAX_FRAMES = 300;
const MIN_FPS = 5;
const MAX_FPS = 24;
const MIN_WIDTH = 160;
const MAX_WIDTH = 1280;
const MAX_FRAME_PIXELS = 1280 * 960;
const MAX_RECORDING_SECONDS = 20;
const SHORTCUTS_KEY = 'loopstamp.shortcuts';

const PRESETS = [
  { name: 'Tiny', width: 360, fps: 8, limit: 1 },
  { name: 'Message', width: 480, fps: 12, limit: 5 },
  { name: 'Pull request', width: 800, fps: 15, limit: 10 },
  { name: 'Docs', width: 960, fps: 12, limit: 0 },
];
const WIDTHS = [240, 360, 480, 640, 800, 960];
const RATES = [8, 12, 15, 20, 24];
const LIMITS = [1, 5, 10, 0];
const TICK_STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];

const $ = (id) => document.getElementById(id);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

const app = $('app');
const frame = $('frame');
const timeline = $('timeline');
const film = $('film');
const previewContext = $('preview').getContext('2d');
const buffer = document.createElement('canvas');
// Opaque letterboxing replaces every pixel when a recorded window changes shape.
const bufferContext = buffer.getContext('2d', { alpha: false });

const state = {
  mode: 'loading', // loading, edit, requesting, recording, exporting, result
  source: null,
  isExample: true,
  time: 0,
  start: 0,
  end: 0,
  playing: false,
  loop: true,
  wantedWidth: PRESETS[2].width,
  fps: PRESETS[2].fps,
  limit: PRESETS[2].limit,
  cover: null,
  drawing: false,
};

/* Formatting */

function formatTime(seconds) {
  const total = Math.round(seconds * 100);
  const rest = total % 6000;
  return `${Math.floor(total / 6000)}:${String(Math.floor(rest / 100)).padStart(2, '0')}.${String(rest % 100).padStart(2, '0')}`;
}

function formatWhole(seconds) {
  const total = Math.floor(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function parseTime(text) {
  const match = /^(?:(\d+):)?(\d+(?:[.,]\d*)?)$/.exec(text.trim());
  return match ? Number(match[1] ?? 0) * 60 + Number(match[2].replace(',', '.')) : null;
}

const trimNumber = (value, digits) => String(Number(value.toFixed(digits)));
const formatSeconds = (seconds) => `${trimNumber(seconds, 2)} s`;

function fileName(name) {
  const slug = name.normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').toLowerCase();
  return `${slug.slice(0, 60) || 'loopstamp'}.gif`;
}

function setIcon(use, name) {
  use.setAttribute('href', `#i-${name}`);
}

/* Limits */

function maxWidth({ width, height } = state.source) {
  return Math.max(1, Math.floor(Math.min(MAX_WIDTH, width, Math.sqrt(MAX_FRAME_PIXELS * width / height))));
}

const outputWidth = () => clamp(state.wantedWidth, Math.min(MIN_WIDTH, maxWidth()), maxWidth());
const maxLength = () => Math.min(MAX_SECONDS, MAX_FRAMES / state.fps);
const minLength = () => Math.min(state.source.duration, 2 / state.fps);
const frameStep = () => 1 / state.fps;

/* Modes */

function setMode(mode) {
  state.mode = mode;
  app.dataset.mode = mode;
  for (const element of document.querySelectorAll('[data-show]')) {
    element.hidden = !element.dataset.show.split(' ').includes(mode);
  }
  const editing = mode === 'edit';
  $('deck').inert = !editing;
  $('settings').inert = !editing;
  $('cover').inert = !editing;
  $('export').disabled = !editing;
  $('open').disabled = !canSwap();
  $('restore').disabled = !canSwap();
  const recording = mode === 'recording';
  $('record').disabled = !canSwap() && !recording;
  $('record').setAttribute('aria-label', recording ? 'Stop recording' : 'Record screen');
  $('record').lastElementChild.replaceChildren(...(recording ? ['Stop'] : ['Record', wideText(' screen')]));
  setIcon($('record').querySelector('use'), recording ? 'stop' : 'record');
  document.title = 'Loopstamp';
}

function wideText(text) {
  const span = document.createElement('span');
  span.className = 'wide';
  span.textContent = text;
  return span;
}

const canSwap = () => state.mode === 'edit' || state.mode === 'result';

let noticeTimer;

function notify(text, tone = 'info') {
  clearTimeout(noticeTimer);
  $('notice').dataset.tone = tone;
  $('notice').hidden = false;
  $('notice-text').textContent = text;
  if (tone === 'info') noticeTimer = setTimeout(hideNotice, 7000);
}

function hideNotice() {
  clearTimeout(noticeTimer);
  $('notice').hidden = true;
  $('notice-text').textContent = '';
}

function messageOf(error, fallback) {
  return error instanceof Error && error.message ? error.message : fallback;
}

/* Source */

/** Runs every draw in turn, including draws that a canceled export left behind. */
function serialize(source) {
  let tail = Promise.resolve();
  const enqueue = (job) => {
    const run = tail.then(job);
    tail = run.then(() => {}, () => {});
    return run;
  };
  const { name, width, height, duration } = source;
  return {
    name, width, height, duration,
    draw: (...args) => enqueue(() => source.draw(...args)),
    dispose: () => enqueue(() => source.dispose()),
  };
}

function adopt(rawSource, { isExample = false } = {}) {
  pause();
  stopDrawing();
  const previous = state.source;
  const source = serialize(rawSource);
  Object.assign(state, {
    source,
    isExample,
    cover: null,
    start: 0,
    end: Math.min(source.duration, maxLength()),
    time: isExample ? source.duration * 0.4 : 0,
  });
  previous?.dispose().catch(() => {});

  const scale = Math.min(1, 1920 / source.width);
  for (const canvas of [$('preview'), buffer]) {
    canvas.width = Math.max(1, Math.round(source.width * scale));
    canvas.height = Math.max(1, Math.round(source.height * scale));
  }
  frame.style.setProperty('--ratio', source.width / source.height);
  $('preview').setAttribute('aria-label', `Preview of ${source.name}`);
  $('clip-name').textContent = source.name;
  $('clip-name').title = source.name;
  $('clip-meta').textContent = `${source.width} × ${source.height}`;
  $('restore').hidden = isExample;
  $('export-error').hidden = true;
  $('export-text').textContent = 'Export GIF';

  setMode('edit');
  renderWidthOptions();
  renderAll();
  renderRuler();
  paint();
  renderFilm();
  if (source.duration > state.end + 0.005) {
    notify(`The first ${formatSeconds(state.end)} are selected. Drag the handles to choose another part.`);
  }
}

async function loadVideo(file) {
  if (!canSwap()) return;
  const previous = state.mode;
  hideNotice();
  pause();
  $('loading-text').textContent = `Opening ${file.name || 'clip'}`;
  setMode('loading');
  try {
    adopt(await openVideo(file));
  } catch (error) {
    setMode(previous);
    notify(messageOf(error, 'This video could not be opened. Try another file.'), 'error');
  }
}

function restoreExample() {
  if (!canSwap()) return;
  hideNotice();
  adopt(demoSource(), { isExample: true });
  $('play').focus();
}

/* Recording */

let recording = null;

async function startRecording() {
  if (!canSwap()) return;
  const previous = state.mode;
  hideNotice();
  pause();
  try {
    // Nothing may await before this call. The browser needs the click gesture.
    const request = recordScreen({ onTick: showRecordingTime });
    setMode('requesting');
    recording = await request;
    $('rec-label').textContent = 'Recording';
    $('stop').disabled = false;
    setMode('recording');
    showRecordingTime(0);
    $('stop').focus();
    const source = await recording.result;
    recording = null;
    adopt(source);
    $('play').focus();
  } catch (error) {
    recording = null;
    setMode(previous);
    $('record').focus();
    const declined = error?.name === 'NotAllowedError' || error?.name === 'AbortError';
    notify(messageOf(error, 'The recording failed. Try again.'), declined ? 'info' : 'error');
  }
}

function showRecordingTime(seconds) {
  if (state.mode !== 'recording') return;
  const text = `${formatWhole(seconds)} / ${formatWhole(MAX_RECORDING_SECONDS)}`;
  $('rec-time').textContent = text;
  document.title = `Recording ${text}`;
}

function stopRecording() {
  if (!recording) return;
  $('stop').disabled = true;
  $('record').disabled = true;
  $('rec-label').textContent = 'Finishing';
  recording.stop();
}

/* Preview */

let wantedTime = null;
let painting = null;

/** Draws the newest requested time and skips the ones that it replaced. */
function paint() {
  wantedTime = state.time;
  painting ??= (async () => {
    try {
      while (wantedTime !== null) {
        const time = wantedTime;
        wantedTime = null;
        await drawPreview(time);
      }
    } finally {
      painting = null;
    }
  })();
  return painting;
}

async function drawPreview(time) {
  const { source } = state;
  try {
    const timing = frameTiming(state.end - state.start, state.fps);
    const selected = time >= state.start && time < state.end;
    const sample = selected ? state.start + timing.sample(timing.indexAt(time - state.start)) : time;
    await source.draw(bufferContext, clamp(sample, 0, Math.max(0, source.duration - 0.001)), buffer.width, buffer.height);
    if (source === state.source) previewContext.drawImage(buffer, 0, 0);
  } catch (error) {
    if (source !== state.source) return;
    pause();
    notify(messageOf(error, 'This frame could not be shown.'), 'error');
  }
}

function seek(time) {
  state.time = clamp(time, 0, state.source.duration);
  renderTime();
  return paint();
}

/* Playback runs at the export frame rate, so the preview moves like the GIF. */

let playRun = 0;
let anchor = { time: 0, at: 0 }; // Clip time at a wall clock time.

function play() {
  if (state.playing || state.mode !== 'edit') return;
  const inside = state.time >= state.start && state.time < state.end - frameStep() / 2;
  anchor = { time: inside ? state.time : state.start, at: performance.now() };
  state.playing = true;
  renderPlaying();
  tick(++playRun);
}

async function tick(run) {
  if (!state.playing || run !== playRun) return;
  let time = anchor.time + (performance.now() - anchor.at) / 1000;
  if (time >= state.end && !state.loop) {
    pause();
    seek(state.start);
    return;
  }
  // The range can change during playback, so check both ends.
  if (time >= state.end || time < state.start) {
    time = state.start;
    anchor = { time, at: performance.now() };
  }
  const timing = frameTiming(state.end - state.start, state.fps);
  const shown = state.start + timing.boundary(timing.indexAt(time - state.start)) / 100;
  if (shown !== state.time) await seek(shown);
  requestAnimationFrame(() => tick(run));
}

function pause() {
  state.playing = false;
  renderPlaying();
}

const togglePlay = () => (state.playing ? pause() : play());

function step(seconds) {
  pause();
  if (Math.abs(seconds) < 1 && state.time >= state.start && state.time <= state.end) {
    const timing = frameTiming(state.end - state.start, state.fps);
    const elapsed = state.time - state.start;
    const index = timing.indexAt(elapsed);
    const next = seconds > 0 ? index + 1 : index - Number(timing.boundary(index) >= elapsed * 100 - 1e-6);
    if (next >= 0 && next < timing.frames) {
      seek(state.start + timing.boundary(next) / 100);
      return;
    }
  }
  seek(state.time + seconds);
}

/* Trim */

function setRange(edge, value) {
  const { duration } = state.source;
  const shortest = minLength();
  const longest = maxLength();
  if (edge === 'start') {
    state.start = clamp(value, 0, duration - shortest);
    state.end = clamp(state.end, state.start + shortest, Math.min(duration, state.start + longest));
  } else if (edge === 'end') {
    state.end = clamp(value, shortest, duration);
    state.start = clamp(state.start, Math.max(0, state.end - longest), state.end - shortest);
  } else {
    const length = state.end - state.start;
    state.start = clamp(value, 0, duration - length);
    state.end = state.start + length;
  }
  settingsChanged();
}

/** Moves an edge and keeps the length when the new edge is past the other one. */
function setMark(edge, value) {
  const length = state.end - state.start;
  const time = clamp(value, 0, state.source.duration);
  if (edge === 'start' && time >= state.end) state.end = Math.min(state.source.duration, time + length);
  if (edge === 'end' && time <= state.start) state.start = Math.max(0, time - length);
  setRange(edge, time);
}

function resetRange() {
  state.start = 0;
  state.end = Math.min(state.source.duration, maxLength());
  settingsChanged();
}

const dragTargets = {
  start: { read: () => state.start, write: (value) => { setRange('start', value); seek(state.start); } },
  end: { read: () => state.end, write: (value) => { setRange('end', value); seek(state.end); } },
  range: { read: () => state.start, write: (value) => { setRange('range', value); seek(state.start); } },
  time: { read: () => state.time, write: seek },
};

function timeAt(clientX) {
  const box = film.getBoundingClientRect();
  return (clientX - box.left) / box.width * state.source.duration;
}

/** Follows one pointer until it is released. */
function follow(event, element, onMove, onEnd) {
  const listeners = new AbortController();
  const { signal } = listeners;
  const own = (handler) => (next) => { if (next.pointerId === event.pointerId) handler(next); };
  const finish = (next) => {
    listeners.abort();
    onEnd?.(next);
  };
  element.setPointerCapture(event.pointerId);
  element.addEventListener('pointermove', own(onMove), { signal });
  element.addEventListener('pointerup', own(finish), { signal });
  element.addEventListener('pointercancel', own(finish), { signal });
}

function startTimelineDrag(event) {
  if (event.button !== 0 || !event.isPrimary || state.mode !== 'edit') return;
  const handle = event.target.closest('[data-drag]');
  const kind = handle?.dataset.drag ?? 'time';
  const target = dragTargets[kind];
  // Keep the grabbed point under the pointer.
  const offset = handle ? target.read() - timeAt(event.clientX) : 0;
  const move = ({ clientX }) => target.write(timeAt(clientX) + offset);
  event.preventDefault();
  pause();
  (handle ?? $('playhead')).focus({ preventScroll: true });
  if (!handle) move(event);
  follow(event, timeline, move);
}

function moveWithKeys(event) {
  const handle = event.target.closest('[data-drag]');
  if (!handle || event.ctrlKey || event.metaKey || event.altKey) return;
  const target = dragTargets[handle.dataset.drag];
  const small = event.shiftKey ? 1 : frameStep();
  const next = {
    ArrowLeft: target.read() - small,
    ArrowDown: target.read() - small,
    ArrowRight: target.read() + small,
    ArrowUp: target.read() + small,
    PageDown: target.read() - 1,
    PageUp: target.read() + 1,
    Home: 0,
    End: state.source.duration,
  }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  pause();
  target.write(next);
}

/* Timeline rendering */

const percent = (time) => `${time / state.source.duration * 100}%`;

function setSlider(element, value, min = 0, max = state.source.duration) {
  element.setAttribute('aria-valuemin', min.toFixed(2));
  element.setAttribute('aria-valuemax', max.toFixed(2));
  element.setAttribute('aria-valuenow', value.toFixed(2));
  element.setAttribute('aria-valuetext', formatTime(value));
}

function renderTime() {
  timeline.style.setProperty('--time', percent(state.time));
  $('clock').textContent = formatTime(state.time);
  setSlider($('playhead'), state.time);
}

function renderPlaying() {
  $('play').classList.toggle('is-playing', state.playing);
  $('play').setAttribute('aria-label', state.playing ? 'Pause' : 'Play');
}

function renderRange() {
  const { start, end, source: { duration } } = state;
  const length = end - start;
  const isMax = length >= maxLength() - 0.005 && length < duration - 0.005;
  const canSlide = length < duration - 0.005;
  timeline.style.setProperty('--in', percent(start));
  timeline.style.setProperty('--out', percent(end));
  $('in-time').value = formatTime(start);
  $('out-time').value = formatTime(end);
  $('length').textContent = `${formatSeconds(length)}${isMax ? ' max' : ''}`;
  $('length').classList.toggle('is-max', isMax);
  $('clock-total').textContent = `/ ${formatTime(duration)}`;
  $('slide').hidden = !canSlide;
  setSlider($('handle-in'), start);
  setSlider($('handle-out'), end);
  setSlider($('slide'), start, 0, duration - length);
}

function renderRuler() {
  const { duration } = state.source;
  const width = film.clientWidth;
  if (!width) return;
  const major = TICK_STEPS.find((size) => size / duration * width >= 68) ?? Math.ceil(duration / 8);
  const minor = major / 5;
  const ticks = [];
  for (let index = 0; index * minor <= duration + 1e-6; index++) {
    const time = index * minor;
    const tickMark = document.createElement('i');
    tickMark.style.left = percent(time);
    if (index % 5 === 0) {
      tickMark.className = 'major';
      if (width - time / duration * width > 38) {
        const label = document.createElement('span');
        label.textContent = major < 1 ? `${trimNumber(time, 1)} s` : formatWhole(time + 1e-6);
        tickMark.append(label);
      }
    }
    ticks.push(tickMark);
  }
  $('ruler').replaceChildren(...ticks);
}

let filmJob = 0;
let filmWidth = 0;
let filmReady = false;

async function renderFilm() {
  const { source } = state;
  const width = film.clientWidth;
  const height = film.clientHeight;
  if (!width || !height) return;
  const job = ++filmJob;
  filmWidth = width;
  filmReady = false;

  const canvas = $('film-canvas');
  const density = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * density);
  canvas.height = Math.round(height * density);
  const context = canvas.getContext('2d');
  const count = clamp(Math.round(width / (height * source.width / source.height)), 1, 24);
  const cell = canvas.width / count;
  const scale = Math.max(cell / source.width, canvas.height / source.height);
  const tile = document.createElement('canvas');
  tile.width = Math.ceil(source.width * scale);
  tile.height = Math.ceil(source.height * scale);
  const tileContext = tile.getContext('2d');

  for (let index = 0; index < count; index++) {
    try {
      await source.draw(tileContext, (index + 0.5) / count * source.duration, tile.width, tile.height);
    } catch {
      return; // The preview reports a broken clip. The strip is only a guide.
    }
    if (job !== filmJob) return;
    context.drawImage(
      tile,
      (tile.width - cell) / 2, (tile.height - canvas.height) / 2, cell, canvas.height,
      index * cell, 0, cell, canvas.height,
    );
  }
  filmReady = true;
}

function refreshFilm() {
  if (state.mode === 'edit' && (!filmReady || film.clientWidth !== filmWidth)) renderFilm();
}

/* Settings */

function makeOption(name, value, ...content) {
  const label = document.createElement('label');
  const input = document.createElement('input');
  input.type = 'radio';
  input.name = name;
  input.value = value;
  label.append(input, ...content);
  return label;
}

function makeText(tag, text) {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

function makeIcon(name) {
  const namespace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(namespace, 'svg');
  const use = document.createElementNS(namespace, 'use');
  setIcon(use, name);
  svg.setAttribute('aria-hidden', 'true');
  svg.append(use);
  return svg;
}

function renderStaticOptions() {
  $('presets').replaceChildren(...PRESETS.map(({ name, width, fps, limit }, index) => makeOption(
    'preset', index,
    makeIcon('check'),
    makeText('b', name),
    makeText('small', `${width} px, ${fps} fps, ${limit ? `${limit} MiB` : 'no limit'}`),
  )));
  $('fps-options').replaceChildren(...RATES.map((rate) => makeOption('fps', rate, makeText('span', rate))));
  $('limit-options').replaceChildren(...LIMITS.map((limit) => (
    makeOption('limit', limit, makeText('span', limit ? `${limit} MiB` : 'None'))
  )));
}

function renderWidthOptions() {
  const widest = maxWidth();
  const widths = [...WIDTHS.filter((width) => width <= widest * 0.92).slice(-5), widest];
  $('width-options').replaceChildren(...widths.map((width) => makeOption('width', width, makeText('span', width))));
  $('width').min = Math.min(MIN_WIDTH, widest);
  $('width').max = widest;
}

function checkOption(group, value) {
  for (const input of $(group).querySelectorAll('input')) input.checked = input.value === String(value);
}

function renderSettings() {
  const width = outputWidth();
  const { fps, limit, source } = state;
  const length = state.end - state.start;
  const preset = PRESETS.findIndex((item) => (
    Math.min(item.width, maxWidth()) === width && item.fps === fps && item.limit === limit
  ));
  checkOption('presets', preset);
  checkOption('width-options', width);
  checkOption('fps-options', fps);
  checkOption('limit-options', limit);
  $('width').value = width;
  $('fps').value = fps;
  $('fps-help').textContent = `Up to ${formatSeconds(maxLength())} at ${fps} fps.`;
  $('sum-size').textContent = `${width} × ${Math.max(1, Math.round(width * source.height / source.width))} px`;
  $('sum-length').textContent = formatSeconds(length);
  $('sum-frames').textContent = `${frameTiming(length, fps).frames} of ${MAX_FRAMES} max`;
}

function setRate(value) {
  const before = state.end - state.start;
  state.fps = clamp(Math.round(value), MIN_FPS, MAX_FPS);
  if (before > maxLength() + 0.005) {
    state.end = state.start + maxLength();
    notify(`Trimmed to ${formatSeconds(maxLength())}, the longest clip at ${state.fps} fps.`);
  }
}

/** A new setting makes an earlier export error out of date. */
function settingsChanged() {
  $('export-error').hidden = true;
  $('export-text').textContent = 'Export GIF';
  renderAll();
}

function renderAll() {
  renderTime();
  renderRange();
  renderSettings();
  renderCover();
}

function readNumber(input, apply) {
  const value = input.valueAsNumber;
  if (Number.isFinite(value)) apply(value);
  settingsChanged();
}

/* Privacy cover */

const MIN_COVER = 0.01;

function setCover({ x, y, w, h }) {
  const width = clamp(w, MIN_COVER, 1);
  const height = clamp(h, MIN_COVER, 1);
  state.cover = { x: clamp(x, 0, 1 - width), y: clamp(y, 0, 1 - height), w: width, h: height };
  settingsChanged();
}

function setCoverEdges(x1, y1, x2, y2) {
  const [left, right] = [clamp(x1, 0, 1), clamp(x2, 0, 1)].sort((a, b) => a - b);
  const [top, bottom] = [clamp(y1, 0, 1), clamp(y2, 0, 1)].sort((a, b) => a - b);
  setCover({ x: left, y: top, w: right - left, h: bottom - top });
}

function clearCover() {
  state.cover = null;
  settingsChanged();
  $('draw-cover').focus();
}

function renderCover() {
  const { cover, drawing } = state;
  $('cover').hidden = !cover;
  $('clear-cover').hidden = !cover;
  $('cover-fields').hidden = !cover;
  $('cover-help').hidden = Boolean(cover);
  $('draw-layer').hidden = !drawing;
  $('draw-cover').setAttribute('aria-pressed', String(drawing));
  $('draw-cover-text').textContent = drawing ? 'Cancel drawing' : cover ? 'Redraw cover' : 'Draw cover';
  if (!cover) return;
  for (const key of ['x', 'y', 'w', 'h']) {
    $('cover').style.setProperty(`--${key}`, `${cover[key] * 100}%`);
    $(`cover-${key}`).value = Math.round(cover[key] * 100);
  }
}

function startDrawing() {
  if (state.mode !== 'edit') return;
  pause();
  state.drawing = true;
  renderCover();
  $('draw-layer').focus({ preventScroll: true });
  frame.scrollIntoView({ block: 'nearest' });
}

function stopDrawing() {
  if (!state.drawing) return;
  state.drawing = false;
  $('draw-layer').classList.remove('is-drawing');
  renderCover();
}

function framePoint({ clientX, clientY }) {
  const box = frame.getBoundingClientRect();
  return { x: (clientX - box.left) / box.width, y: (clientY - box.top) / box.height };
}

const placeCover = (x, y) => setCover({ x: x - 0.15, y: y - 0.07, w: 0.3, h: 0.14 });

function finishDrawing() {
  stopDrawing();
  $('cover').focus({ preventScroll: true });
}

function drawCover(event) {
  if (event.button !== 0 || !event.isPrimary) return;
  event.preventDefault();
  const layer = $('draw-layer');
  const from = framePoint(event);
  const moved = (next) => Math.hypot(next.clientX - event.clientX, next.clientY - event.clientY) > 5;
  let dragging = false;
  follow(event, layer, (next) => {
    dragging ||= moved(next);
    if (!dragging) return;
    layer.classList.add('is-drawing');
    const to = framePoint(next);
    setCoverEdges(from.x, from.y, to.x, to.y);
  }, (next) => {
    if (next.type === 'pointercancel' && !dragging) return;
    if (!dragging) placeCover(from.x, from.y);
    finishDrawing();
  });
}

function dragCover(event) {
  if (event.button !== 0 || !event.isPrimary || state.mode !== 'edit') return;
  event.preventDefault();
  const element = $('cover');
  element.focus({ preventScroll: true });
  const from = framePoint(event);
  const { x, y, w, h } = state.cover;
  const corner = event.target.dataset.corner;
  follow(event, element, (next) => {
    const to = framePoint(next);
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    if (!corner) {
      setCover({ x: x + dx, y: y + dy, w, h });
      return;
    }
    const west = corner.includes('w');
    const north = corner.includes('n');
    setCoverEdges(x + (west ? dx : 0), y + (north ? dy : 0), x + w + (west ? 0 : dx), y + h + (north ? 0 : dy));
  });
}

function coverKeys(event) {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.key === 'Delete' || event.key === 'Backspace') {
    event.preventDefault();
    clearCover();
    return;
  }
  const delta = { ArrowLeft: [-0.01, 0], ArrowRight: [0.01, 0], ArrowUp: [0, -0.01], ArrowDown: [0, 0.01] }[event.key];
  if (!delta) return;
  event.preventDefault();
  const { x, y, w, h } = state.cover;
  if (event.shiftKey) setCover({ x, y, w: Math.min(w + delta[0], 1 - x), h: Math.min(h + delta[1], 1 - y) });
  else setCover({ x: x + delta[0], y: y + delta[1], w, h });
}

function readCoverField(key) {
  readNumber($(`cover-${key}`), (value) => {
    const cover = { ...state.cover, [key]: value / 100 };
    // Typing a size never moves the cover, so it stops at the edge of the clip.
    if (key === 'w') cover.w = Math.min(cover.w, 1 - cover.x);
    if (key === 'h') cover.h = Math.min(cover.h, 1 - cover.y);
    setCover(cover);
  });
}

/* Export */

let exportControl = null;
let resultUrl = null;

async function runExport() {
  if (state.mode !== 'edit') return;
  hideNotice();
  pause();
  stopDrawing();
  filmJob++;
  const { source, start, end, fps, limit, cover } = state;
  const request = { start, end, width: outputWidth(), fps, maxBytes: limit * MiB, mask: cover && { ...cover } };
  const control = new AbortController();
  exportControl = control;
  $('export-error').hidden = true;
  $('cancel').disabled = false;
  showProgress(0, 'Starting');
  setMode('exporting');
  $('cancel').focus();
  try {
    const result = await exportGif(source, { ...request, signal: control.signal, onProgress: showProgress });
    control.signal.throwIfAborted();
    showResult(result, request);
  } catch (error) {
    setMode('edit');
    if (control.signal.aborted) {
      notify('Export canceled.');
    } else {
      $('export-error').textContent = messageOf(error, 'The export failed. Try again.');
      $('export-error').hidden = false;
      $('export-text').textContent = 'Try again';
    }
    $('export').focus();
    refreshFilm();
    paint();
  } finally {
    exportControl = null;
  }
}

function showProgress(fraction, message) {
  const value = clamp(Number(fraction) || 0, 0, 1);
  const label = `${Math.floor(value * 100)}%`;
  $('progress').value = value;
  $('progress-value').textContent = label;
  if (message) $('progress-text').textContent = message;
  if (exportControl && state.mode === 'exporting') document.title = `${label} exported`;
}

function cancelExport() {
  $('cancel').disabled = true;
  exportControl?.abort();
}

function showResult({ blob, width, height, fps, frames }, request) {
  const { source } = state;
  const inMiB = blob.size >= MiB;
  const size = inMiB ? (blob.size / MiB).toFixed(2) : (blob.size / 1024).toFixed(blob.size < 10240 ? 1 : 0);
  $('result-size').replaceChildren(size, ' ', makeText('span', inMiB ? 'MiB' : 'KiB'));
  $('result-bytes').textContent = `${blob.size.toLocaleString('en-US')} bytes`;
  const limitMiB = request.maxBytes / MiB;
  const fits = !limitMiB || blob.size <= request.maxBytes;
  $('result-limit').hidden = !limitMiB;
  $('result-limit').dataset.tone = fits ? 'ok' : 'error';
  $('result-limit-text').textContent = `${fits ? 'Fits' : 'Over'} your ${limitMiB} MiB limit`;
  setIcon($('result-limit-icon'), fits ? 'check' : 'alert');
  $('result-dimensions').textContent = `${width} × ${height} px`;
  $('result-fps').textContent = `${trimNumber(fps, 1)} fps`;
  $('result-frames').textContent = frames;
  $('result-length').textContent = formatSeconds(request.end - request.start);
  $('result-cover').textContent = request.mask ? 'Applied' : 'None';
  $('result-name').textContent = fileName(source.name);

  const reduced = width < request.width || fps < request.fps - 0.5;
  $('result-note').hidden = !reduced;
  if (reduced) {
    $('result-note').textContent = `Reduced from ${request.width} px at ${request.fps} fps${limitMiB ? ' to fit the limit' : ''}.`;
  }

  if (resultUrl) URL.revokeObjectURL(resultUrl);
  resultUrl = URL.createObjectURL(blob);
  const image = $('result-image');
  // Never reuse a previous result while the new image is decoding.
  image.hidden = true;
  image.removeAttribute('src');
  $('result-still').hidden = true;
  $('result-still').width = 0;
  image.width = width;
  image.height = height;
  image.alt = `Exported GIF of ${source.name}`;
  image.src = resultUrl;
  $('download').href = resultUrl;
  $('download').download = fileName(source.name);
  setMode('result');
  setResultPlaying(!reducedMotion.matches);
  renderResultScale();
  $('result-title').focus();
}

let resultPlaying = true;

/** Browsers cannot pause a GIF, so a still of its first frame stands in. */
async function setResultPlaying(playing) {
  resultPlaying = playing;
  const url = resultUrl;
  setIcon($('result-toggle-icon'), playing ? 'pause' : 'play');
  $('result-toggle-text').textContent = playing ? 'Pause' : 'Play GIF';
  const image = $('result-image');
  const still = $('result-still');
  if (!playing) {
    try {
      await image.decode();
    } catch {
      if (url === resultUrl && !resultPlaying && state.mode === 'result') {
        notify('This browser could not display a still preview. Open the GIF to check it before sharing.', 'error');
      }
      return;
    }
    if (resultPlaying || url !== resultUrl || state.mode !== 'result') return;
    still.width = image.naturalWidth;
    still.height = image.naturalHeight;
    still.getContext('2d').drawImage(image, 0, 0);
  }
  still.hidden = playing;
  image.hidden = !playing;
  renderResultScale();
}

function renderResultScale() {
  if (state.mode !== 'result') return;
  const image = $('result-image');
  const shown = (image.hidden ? $('result-still') : image).clientWidth;
  const scale = shown / (Number(image.getAttribute('width')) || shown);
  // The image has no size until it has loaded. The observer then runs this again.
  $('result-scale').textContent = !shown ? '' : scale < 0.995 ? `Shown at ${Math.round(scale * 100)}%` : 'Actual size';
}

function editAgain() {
  if (state.mode !== 'result') return;
  setMode('edit');
  renderRuler();
  refreshFilm();
  $('export').focus();
}

/* Keyboard */

const shortcuts = {
  ' ': togglePlay,
  arrowleft: (event) => step(event.shiftKey ? -1 : -frameStep()),
  arrowright: (event) => step(event.shiftKey ? 1 : frameStep()),
  home: () => { pause(); seek(state.start); },
  end: () => { pause(); seek(state.end); },
  i: () => setMark('start', state.time),
  o: () => setMark('end', state.time),
  l: toggleLoop,
  c: () => (state.drawing ? stopDrawing() : startDrawing()),
};

function toggleLoop() {
  state.loop = !state.loop;
  $('loop').setAttribute('aria-pressed', String(state.loop));
}

function handleKey(event) {
  if (event.defaultPrevented || event.isComposing) return;
  if (event.key === 'Escape' && state.drawing) {
    stopDrawing();
    $('draw-cover').focus();
    return;
  }
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    if (state.mode !== 'edit') return;
    event.preventDefault();
    document.activeElement?.blur(); // Commits a value that is still being typed.
    runExport();
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey || state.mode !== 'edit' || !$('shortcuts-on').checked) return;
  const control = event.target.closest('input, button, a, [popover]');
  const isRadio = control?.type === 'radio';
  if (control?.matches('[popover], input') && !isRadio) return;
  // Buttons own Space. Radio groups own the arrow keys.
  if (event.key === ' ' && control && !(isRadio && control.checked)) return;
  if (isRadio && event.key.startsWith('Arrow')) return;
  const action = shortcuts[event.key.toLowerCase()];
  if (!action || (event.repeat && !event.key.startsWith('Arrow'))) return;
  event.preventDefault();
  action(event);
}

/* Drop */

const hasFiles = (event) => event.dataTransfer?.types.includes('Files');

function handleDrop(event) {
  if (!hasFiles(event)) return;
  event.preventDefault();
  $('drop').hidden = true;
  if (!canSwap()) return;
  const files = [...event.dataTransfer.files];
  const video = files.find((file) => file.type.startsWith('video/')) ?? files.find((file) => !file.type);
  if (video) loadVideo(video);
  else notify('Drop a video file, such as MP4 or WebM.', 'error');
}

/* Wiring */

function on(id, type, handler) {
  $(id).addEventListener(type, handler);
}

on('open', 'click', () => $('file').click());
on('file', 'change', ({ target }) => {
  const [file] = target.files;
  target.value = ''; // Lets the same file be chosen again.
  if (file) loadVideo(file);
});
on('record', 'click', () => (state.mode === 'recording' ? stopRecording() : startRecording()));
on('stop', 'click', stopRecording);
on('restore', 'click', restoreExample);
on('notice-close', 'click', hideNotice);

on('play', 'click', togglePlay);
on('step-back', 'click', () => step(-frameStep()));
on('step-forward', 'click', () => step(frameStep()));
on('loop', 'click', toggleLoop);
on('mark-in', 'click', () => setMark('start', state.time));
on('mark-out', 'click', () => setMark('end', state.time));
on('reset-range', 'click', resetRange);
for (const [id, edge] of [['in-time', 'start'], ['out-time', 'end']]) {
  on(id, 'focus', ({ target }) => target.select());
  on(id, 'change', ({ target }) => {
    const time = parseTime(target.value);
    if (time === null) {
      renderRange();
      return;
    }
    pause();
    setMark(edge, time);
    seek(state[edge]);
  });
}
timeline.addEventListener('pointerdown', startTimelineDrag);
timeline.addEventListener('keydown', moveWithKeys);

on('presets', 'change', ({ target }) => {
  const { width, fps, limit } = PRESETS[target.value];
  state.wantedWidth = width;
  state.limit = limit;
  setRate(fps);
  settingsChanged();
});
on('width-options', 'change', ({ target }) => { state.wantedWidth = Number(target.value); settingsChanged(); });
on('fps-options', 'change', ({ target }) => { setRate(Number(target.value)); settingsChanged(); });
on('limit-options', 'change', ({ target }) => { state.limit = Number(target.value); settingsChanged(); });
on('width', 'change', ({ target }) => readNumber(target, (value) => {
  state.wantedWidth = clamp(Math.round(value), Number(target.min), Number(target.max));
}));
on('fps', 'change', ({ target }) => readNumber(target, setRate));

on('draw-cover', 'click', () => (state.drawing ? stopDrawing() : startDrawing()));
on('clear-cover', 'click', clearCover);
on('draw-layer', 'pointerdown', drawCover);
on('draw-layer', 'keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  if (event.ctrlKey || event.metaKey) return;
  event.preventDefault();
  placeCover(0.5, 0.5);
  finishDrawing();
});
on('cover', 'pointerdown', dragCover);
on('cover', 'keydown', coverKeys);
for (const key of ['x', 'y', 'w', 'h']) on(`cover-${key}`, 'change', () => readCoverField(key));

on('export', 'click', runExport);
on('cancel', 'click', cancelExport);
on('edit-again', 'click', editAgain);
on('result-toggle', 'click', () => setResultPlaying(!resultPlaying));

on('shortcuts-on', 'change', ({ target }) => {
  try {
    localStorage.setItem(SHORTCUTS_KEY, target.checked ? 'on' : 'off');
  } catch {
    // Storage can be blocked. The choice then lasts until the page closes.
  }
});
try {
  $('shortcuts-on').checked = localStorage.getItem(SHORTCUTS_KEY) !== 'off';
} catch {
  // Shortcuts stay on when storage is blocked.
}

document.addEventListener('keydown', handleKey);
document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
window.addEventListener('dragenter', (event) => { if (hasFiles(event) && canSwap()) $('drop').hidden = false; });
window.addEventListener('dragover', (event) => { if (hasFiles(event)) event.preventDefault(); });
on('drop', 'dragleave', () => { $('drop').hidden = true; });
window.addEventListener('drop', handleDrop);

let resizeTimer;
new ResizeObserver(() => {
  if (!state.source || state.mode === 'result') return;
  renderRuler();
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(refreshFilm, 200);
}).observe(film);
new ResizeObserver(renderResultScale).observe($('result-image').parentElement);

renderStaticOptions();
adopt(demoSource(), { isExample: true });

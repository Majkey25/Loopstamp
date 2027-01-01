// The generated offline file replaces this loader with embedded WASM bytes.
async function loadBinary() {
  const url = new URL('./engine.wasm', import.meta.url);
  if (typeof process !== 'undefined' && process.versions?.node) {
    return (await import('node:fs/promises')).readFile(url);
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error('Could not load the GIF encoder.');
  return response.arrayBuffer();
}

let compiled;
const words = 165152;

// One WASM instance per encoding attempt. Reuse its scratch space across frames.
export async function createEncoder(width, height, { fullFrames = false } = {}) {
  if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 65535)
      || width * height > 4194304) throw new RangeError('Choose a smaller frame size.');
  compiled ??= loadBinary().then(buffer => WebAssembly.compile(buffer)).catch(error => {
    compiled = null;
    throw error;
  });
  const wasm = new WebAssembly.Instance(await compiled).exports;
  wasm.__wasm_call_ctors?.();
  const n = width * height;
  const base = wasm.blood_alloc(4 * words + 768 + 32768 + n * 8 + 32, 16) >>> 0;
  if (!base) throw new Error('Out of memory. Try a smaller width.');
  const colors = base + 4 * words;
  const lut = colors + 768;
  const input = lut + 32768;
  const previous = input + 4 * n;
  const delta = previous + n;
  const output = delta + n;
  const memory = new Uint8Array(wasm.memory.buffer);
  const trap = new Int32Array(wasm.memory.buffer, wasm.__blood_last_trap_ptr(), 1);
  function checked(value) {
    if (value < 0 || trap[0]) throw new Error('GIF encoder stopped. Check your input and try a smaller size.');
    return value;
  }
  function copy(rgba) {
    if (!(rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray) || rgba.length !== 4 * n)
      throw new RangeError('Each frame needs four RGBA bytes per pixel.');
    memory.set(rgba, input);
  }

  const chunks = [];
  let size = 0, last = null, samples = 0, ended = false;
  function append(chunk) { chunks.push(chunk); size += chunk.length; }
  function ensure(condition) {
    if (!condition || ended) throw new Error('Sample frames, call begin, then add frames and finish once.');
  }
  return {
    sample(rgba) {
      ensure(!size && samples < 16);
      copy(rgba);
      checked(wasm.train(input, 4 * n, base, words));
      samples++;
    },
    begin() {
      ensure(!size && samples);
      const count = checked(wasm.palette(base, words, colors, 768, lut, 32768));
      // Reuse the histogram for LZW and an exact-color table that persists across frames.
      const extras = new Int32Array(wasm.memory.buffer, base + 4 * 16384, 1026);
      extras.fill(0);
      extras[1024] = count;
      extras[1025] = Number(count < 231);
      append(Uint8Array.of(71, 73, 70, 56, 57, 97, width, width >> 8, height, height >> 8, 247, 0, 0));
      append(memory.subarray(colors, colors + 768));
      // NETSCAPE2.0 loop extension. Repeat indefinitely.
      append(Uint8Array.of(33, 255, 11, 78, 69, 84, 83, 67, 65, 80, 69, 50, 46, 48, 3, 1, 0, 0, 0));
    },
    add(rgba, delay) {
      ensure(size);
      if (!Number.isInteger(delay) || delay < 2 || delay > 65535) throw new RangeError('Invalid frame delay.');
      copy(rgba);
      const len = checked(wasm.frame(width, height, last && !fullFrames ? 0 : 1, input, 4 * n, lut, 32768,
        colors, 768, previous, n, delta, n, base, 17410, output, 2 * n + 32));
      if (!len) {
        const total = (last[4] | last[5] << 8) + delay;
        if (total > 65535) throw new RangeError('One continuous frame cannot exceed 655 seconds.');
        last[4] = total & 255;
        last[5] = total >> 8;
        return;
      }
      const payload = len - 8;
      const frame = new Uint8Array(19 + payload + Math.ceil(payload / 255) + 1);
      // Leave the previous frame on screen. Only later frames use transparency.
      frame.set([33, 249, 4, last ? 5 : 4, delay & 255, delay >> 8, 255, 0, 44]);
      frame.set(memory.subarray(output, output + 8), 9);
      frame[18] = 8;
      let p = 19;
      for (let i = 8; i < len; i += 255) {
        const count = Math.min(len - i, 255);
        frame[p++] = count;
        frame.set(memory.subarray(output + i, output + i + count), p);
        p += count;
      }
      append(frame);
      last = frame;
    },
    get bytes() { return size + 1; },
    finish() {
      ensure(last);
      const gif = new Uint8Array(size + 1);
      let offset = 0;
      for (const chunk of chunks) { gif.set(chunk, offset); offset += chunk.length; }
      gif[size] = 59;
      ended = true;
      return gif;
    },
  };
}

# How much do frame differences save?

The benchmark renders the built-in Coast ride example for five seconds at 10 fps. For each width it feeds the same RGBA pixels to two instances of the Blood encoder. One writes every frame in full. The other computes a bounding rectangle and makes unchanged pixels transparent.

![Full-frame and changed-region sizes for the same animation](size.svg)

| Frame size | Full frames | Changed regions | Bytes saved |
| --- | ---: | ---: | ---: |
| 320 × 180 | 1,104,719 | 153,467 | 86.1% |
| 640 × 360 | 2,862,509 | 396,252 | 86.2% |
| 960 × 540 | 4,912,794 | 666,379 | 86.4% |

Both modes use a shared palette per animation, the same sample indices and the same LZW implementation. The script decodes the outputs with an independent library, **omggif**. It compares all four channels of each composited frame and checks every delay. All 150 frame pairs agreed.

This comparison isolates frame differences after color reduction. It does not measure fidelity to the original 24-bit artwork, compare against another program or establish a typical saving. The map has a large static area. Camera pans, noise and film grain are much harder to compress.

## Reproduce

After installing the development packages, run

```sh
node scripts/measure.mjs
```

The [script](../scripts/measure.mjs) renders the demo in Chrome. It writes three GIFs and a JSON file to `out`. It samples the timeline at exact tenths of a second. The interactive editor samples within each frame interval to avoid landing on a video seek boundary. Fonts, rasterization, clip timing and browser versions can affect sizes. The committed [measurements](measurements.json) record the browser version for this run on Windows. The [chart script](../scripts/chart.mjs) reads that snapshot.

## Other checks

A separate local integration check used a 20-second 1920 × 1080 H.264 video of an FFmpeg test pattern generated at 15 fps. At 800 × 450 and 15 fps the decoded GIF had 300 frames and 2,000 centiseconds of total delay. The [browser checks](../scripts/browser.mjs) also import a generated WebM recording, use a real MediaRecorder with a canvas in place of the screen picker and test a covered export, cancellation and a 1 MiB budget. They do not grant access to a physical display.

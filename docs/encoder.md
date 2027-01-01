# Inside the GIF encoder

The editor passes one RGBA frame at a time to a [WebAssembly bridge](../site/engine.mjs). Each export attempt has its own instance, byte buffers, palette and dictionary. The current clip stays in the browser. The application does not send frames to a service.

## Color

[palette.blood](../engine/palette.blood) samples up to nine frames in the editor and groups RGB values into 32 × 32 × 32 bins. Each bin keeps the channel sums and pixel count. For large frames the sampler uses a stride to reduce work.

The encoder divides the occupied bins along the channel with the largest spread. It chooses the next box using spread and population, then splits it near the weighted median. Up to 223 entries come from those boxes. Eight color anchors provide a fallback for events between samples.

[gif.blood](../engine/gif.blood) can append exact RGB values to spare palette slots as new frames arrive. This keeps small differences between flat UI colors that would otherwise share a bin. Earlier entries never change. The final palette goes into the file header when encoding finishes. Entry 255 is reserved for transparent pixels. A clip with many colors will lose some color precision.

## Motion and timing

The [export planner](../site/export.mjs) rounds cumulative frame boundaries to centiseconds. This avoids adding a per-frame rounding error to the clip length. Preview and export sample the middle of each interval. When the planner reduces the frame rate, the final sample times can change. Preview the actual GIF to check the result.

The first frame fills the canvas. For each later frame, Blood compares the palette indices with the previous frame and keeps a bounding rectangle. Unchanged pixels in the rectangle are transparent. GIF disposal method 1 leaves the previous image in place. If no index changed, the encoder adds the delay to the previous image. That is why the number of images inside a GIF can be lower than the number of samples.

## Compression

The GIF encoder combines a prefix code and a suffix byte into a 20-bit key. An open-addressed table maps the key to its dictionary code. GIF codes start at nine bits and grow to twelve. When the dictionary fills, the encoder emits a clear code and resets it. JavaScript wraps the packed bytes in GIF89a sub-blocks, writes the loop extension and appends the trailer.

For size-limited exports, the planner checks the byte count as it goes. It can stop a failed attempt early, reduce width or frame rate, and try again. It allows up to eight attempts. The final check uses the complete GIF including its trailer. This is a bounded search. It cannot guarantee the best possible quality at a given size.

## Rebuild from source

Use [Blood 0.0.30](https://github.com/anomalyco/blood/releases/tag/v0.0.30). Put the compiler on PATH and keep its share directory with it. Set `BLOOD_CC` and `BLOOD_WASM_LD` to the full paths of Clang and wasm-ld. The tested toolchain uses the LLVM binaries from Android NDK 28.2.13676358. No Android device is needed.

From the repository root in PowerShell, with the two paths set, run

```powershell
$env:BLOOD_CPU = 'generic'
Set-Location engine
blood check
blood lint
blood test --engine vm
blood build --target wasm32 --emit cdylib --release -o ../site/engine.wasm
Set-Location ..
npm ci --ignore-scripts
npm test
npm run offline
npm run browser
```

The [Linux workflow](../.github/workflows/ci.yml) verifies the compiler archive and rebuilds the same module. It runs independent GIF decoding tests against the rebuilt engine. The site ships a precompiled module so visitors need no build tools.

See [source references](../NOTICE.md), [the GIF89a specification](https://www.w3.org/Graphics/GIF/spec-gif89a.txt) and the [benchmark](measurements.md).

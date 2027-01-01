# Credits

Copyright (c) 2027 Majkey25 and Loopstamp contributors.

Loopstamp reimplements the screen-to-GIF workflow and encoding stages of
[ScreenToGif](https://github.com/NickeManarin/ScreenToGif), by Nicke Manarin and
the ScreenToGif contributors. The reference revision is
[b988d1a](https://github.com/NickeManarin/ScreenToGif/tree/b988d1afd6dda4dbf1aff6971ceb6dc70b46ad04).
Loopstamp is independent and uses the Microsoft Public License. See LICENSE.txt.

Reference implementations

- [GIF assembly](https://github.com/NickeManarin/ScreenToGif/blob/b988d1afd6dda4dbf1aff6971ceb6dc70b46ad04/ScreenToGif.Util/Codification/Gif/Encoder/GifFile.cs)
- [Median cut](https://github.com/NickeManarin/ScreenToGif/blob/b988d1afd6dda4dbf1aff6971ceb6dc70b46ad04/ScreenToGif.Util/Codification/Gif/Encoder/Quantization/MedianCutQuantizer.cs)
- [LZW encoder](https://github.com/NickeManarin/ScreenToGif/blob/b988d1afd6dda4dbf1aff6971ceb6dc70b46ad04/ScreenToGif.Util/Codification/Gif/Encoder/LZWEncoder.cs)

The Blood implementation uses integer histogram bins and a bounded prefix table.
It does not load ScreenToGif or its .NET dependencies. The fictional Coast ride
map and animated demo were created for this project. The performance examples
use only this generated material.

## Blood runtime

The encoder was compiled with [Blood 0.0.30](https://github.com/anomalyco/blood/releases/tag/v0.0.30).
The linked runtime is available under the following terms.

MIT License

Copyright (c) 2026 Anomaly

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

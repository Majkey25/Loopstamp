# Record, trim and share

[Open Loopstamp](https://majkey25.github.io/Loopstamp/) or download [Loopstamp.html](https://github.com/Majkey25/Loopstamp/releases/download/v1.0.0/Loopstamp.html) and open it in a current desktop browser. Keep the HTML file if you want to work offline.

## Choose a clip

- **Open video** accepts a local file the browser can decode and seek. Try MP4 with H.264 or WebM with VP8. You can also drop the file into the page.
- **Record screen** asks the browser to share a surface. Choose a tab or window to keep other apps out of the recording. The editor requests video only. Use **Stop** or the browser's stop-sharing button. The editor requests a stop at 20 seconds.
- **Restore example** loads the included Coast ride animation. It uses no external maps or images.

The browser controls capture permissions. Some phones, embedded browsers and local file contexts do not support screen capture. Try the HTTPS edition on a desktop or open a video you recorded separately.

## Choose the moment

Drag the green handles or enter the in and out times. Move the playhead with the mouse or arrow keys. You can select a later section of a long video. The editor limits the selection to 20 seconds and 300 samples. At 24 fps the longest selection is 12.5 seconds.

| Key | Action |
| --- | --- |
| Space | Play or pause |
| Left or Right | Move by a frame |
| Shift + Left or Right | Move by a second |
| I or O | Mark the beginning or end |
| C | Draw a cover |
| L | Toggle preview looping |
| Ctrl or Command + Enter | Export |

The keyboard button lists the shortcuts. Its switch lets you turn off single-key commands. This preference can be stored in the browser.

## Cover a detail

Choose **Draw cover**, then drag a rectangle over the sensitive area. You can also press Enter to place one and adjust its position and size. The cover is part of the exported pixels. It does not follow a face, window or cursor. The original video and editor timeline can still show the detail. Check the entire exported loop before sharing it, especially if a window moves or changes size.

## Fit a limit

Choose the width and frame rate you want first. A 1 MiB limit means 1,048,576 bytes. Some services use decimal MB. Check the exact byte count against their limit. A lower frame rate may make fast gestures harder to follow. A narrow image may make text hard to read. Shortening a clip often preserves both.

![Completed export showing the actual GIF and final size](result.png)

**Edit again** keeps the clip and settings. Download before leaving the page or replacing a clip. Closing the page discards the in-memory edit. The editor does not upload the clip, store a project or ask for an account.

## Small screens

The preview and timeline come first. Scroll for settings. The export button stays within reach.

<img src="mobile.png" width="390" alt="The editor at a 390-pixel viewport, with the clip above the timeline and settings">

This screenshot comes from a desktop browser at a narrow viewport. Device capabilities vary.

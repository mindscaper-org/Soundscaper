---
title: Your first Framescaper project
description: Import video, make a timeline edit, and prepare the sequence for export.
sidebar:
  order: 2
---

## 1. Import a video

Choose **File → Import** and select a supported video. Imported video and its
extracted audio enter the Project Bin as one media item and are normally placed
on adjacent linked lanes.

Use **File → Import** for MP4, MOV, WebM, or Matroska (`.mkv`) when your browser
or desktop build can decode the source codec. The project keeps the encoded
picture from the original. Posters and filmstrip thumbnails are disposable
previews and can be regenerated. Use the legacy video commands when you need
an editing copy for a codec the playback runtime cannot open.

On desktop, choose **File > Import CineForm as MP4** to edit a CineForm MOV.
This requires a compatible external FFmpeg installation, configured under
**Edit > Preferences > General**. The project saves an SDR H.264 copy with AAC
from the first audio track, when present. The selected MOV stays on disk.

## 2. Review source and sequence

Use the Source Monitor to inspect material before placing or adjusting it. Use
the Video Preview to inspect the composed sequence.

Linked picture and audio edits move, split, trim, and stretch together unless
you explicitly unlink them. Play across each edit to verify both picture and
sound.

## 3. Arrange and finish

Use timeline edit commands for ordinary trims and moves. Framescaper also
exposes video effects, geometry, compositing, nested sequences, and multicamera
commands when the current selection supports them.

Save the local project, then continue to [video export](/framescaper/video-export/).

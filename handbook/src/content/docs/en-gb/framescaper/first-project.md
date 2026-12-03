---
title: "Your first Framescaper project"
description: "Import video, make a timeline edit, and prepare the sequence for export."
sidebar:
  order: 2
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"aya-expanse:32b","modelDigest":"1603440383bd5504dc7afd01c0407b425b988dde650a8dc1a737433baa3cd432"},"factPacketSha256":"83fefbe7938b1dd66b89b827a463b208e607e2c56a71d23f52ed51a29ed2d86a","model":"gpt-6-luna","modelProvider":"codex-subagent","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"83fefbe7938b1dd66b89b827a463b208e607e2c56a71d23f52ed51a29ed2d86a","targetLocale":"en-GB"} -->

## 1. Import a video

Select **File → Import** and choose a supported video file. The imported video and its extracted audio will appear in the Project Bin as a single media item, typically arranged on adjacent linked lanes.

The original video is saved as project media, while posters and filmstrip thumbnails are disposable previews that can be regenerated as needed.

On desktop, choose **File > Import CineForm as MP4** to edit a CineForm MOV. This requires a compatible external FFmpeg installation, configured under **Edit > Preferences > General**. The project saves an SDR H.264 copy with AAC from the first audio track, when present. The selected MOV stays on disk.

## 2. Review source and sequence

Utilise the Source Monitor to examine your material before placement or adjustment. The Video Preview is ideal for inspecting the composed sequence.

Linked picture and audio edits are synchronised by default, moving, splitting, trimming, and stretching together. Ensure you review both picture and sound across each edit by playing through them.

## 3. Arrange and finish

Employ timeline edit commands for standard trims and moves. Framescaper also provides access to video effects, geometry adjustments, compositing options, nested sequences, and multicamera commands when applicable to the current selection.

Save your local project, then proceed to [video export](/framescaper/video-export/).
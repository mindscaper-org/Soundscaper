---
title: "Play MIDI through an instrument"
description: "Choose a synthesizer for MIDI notes and retain the editable performance."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","targetLocale":"en-GB"} -->

Choose a synthesizer for MIDI notes and retain the editable performance.

## Before you start

Open or import MIDI, or create a new track in Soundscaper. Built-in playback choices vary from optional native instruments. Native plug-in instruments require the desktop app and the matching enabled plug-in.

## Steps

1. Choose **Tracks > Add new track > MIDI track (beta)** if you need a track.
2. Open **Window > Piano roll (beta)**. Click an empty spot on the grid to add a note. Right-click a note to remove it, or select it and press **Delete**. Drag a bar in the velocity lane to change how hard a note is played.
3. Choose **Instrument** below **Effects** in the MIDI track header. For a native instrument, open **Instrument settings** to adjust its sound and save a preset.
4. Start playback, check notes and sustain, then save and reopen the project.

## Check the result

You should hear the selected instrument while the notes remain editable in the piano roll. Instrument settings and presets should return on reopen when the required plug-in is installed.

## Export with different MIDI channels

Choose **File > Export other > Export MIDI with channel mapping** to assign the output channel for each track in the MIDI file. Playback in the project keeps its existing channel assignments.

## Limits and recovery

Native instruments are offered on MIDI tracks rather than ordinary audio tracks. A saved preset does not bundle the plug-in binary or its external libraries. Bundled instruments are enabled by default on supported desktop packages; other instruments may need [Plugin Manager](/soundscaper/use-desktop-plugins/). Check playback and export on the destination machine before relying on the same timbre.

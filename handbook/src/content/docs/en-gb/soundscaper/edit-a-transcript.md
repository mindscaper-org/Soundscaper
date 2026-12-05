---
title: "Cut spoken audio through its transcript"
description: "Select words in a timed transcript to navigate and edit their audio."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gpt-6-luna","modelProvider":"codex-subagent"},"factPacketSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","targetLocale":"en-GB"} -->

Select words in a timed transcript to navigate and edit their audio.

## Before you start

Open a project containing speech. New transcript generation requires the desktop app, a compatible installed local model, and your explicit consent. An existing timed transcript can be used without generating it again.

## Steps

1. Open **Edit > Transcript-based editing**.
2. Choose **Generate transcript** when available and follow the model and permission prompts. Wait for the audio tracks to finish processing.
3. Click a word to navigate to its audio. Double-click a word to select it, then check the highlighted timeline range.
4. With focus in the transcript, press **Backspace** or **Delete** to remove the selected words and their associated audio. Listen to the join and use **Undo** if needed.

## Check the result

The transcript and audio edit together, and the selected passage becomes visible without changing your zoom. Save, close, and reopen the panel to continue working on the retained transcript.

## Split the recording by speaker

1. Select the transcribed recording in the desktop app. Open **Analyze > Speech > Identify Speakers**, analyse the recording, and apply **Attributed transcript** from the result review.
2. Select the audio clip or its track, then choose **Edit > Split by Speaker**. Each detected speaker gets an editable track with clips at their original timeline positions.
3. Unmute the speaker tracks you want to hear. Mute the original track when listening to the split on its own. Use **Undo** to remove all the new tracks together.

The web editor can split a recording with an existing attributed transcript. Each clip contains the recording as heard during that segment, including any voices that overlap.

## Render audio with its transcript {#render-audio-with-its-transcript}

Choose **Tracks > Mix & Render** to render tracks with their existing transcripts. The rendered clips show the timed text in **Edit > Transcript-based editing**, including overlapping speech in a mix. The transcripts stay with the rendered clips when you save and reopen the project.

## Limits and recovery

Transcription and word timing can be wrong: listen before deleting. The web editor explains that generation is desktop-only rather than downloading or running a model. A transcript is an editing aid, not a guaranteed verbatim record. Keep a [snapshot](/soundscaper/save-session-snapshots/) before substantial dialogue cuts.

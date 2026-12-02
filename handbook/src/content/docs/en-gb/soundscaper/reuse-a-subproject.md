---
title: "Reuse a saved project as linked audio"
description: "Insert a saved project into another arrangement and follow its later edits."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","targetLocale":"en-GB"} -->

Insert a saved project into another arrangement and follow its later edits.

## Before you start

On desktop, save the child as an `.sscape` file. In the browser, save it in the same local project library. Finish its mix first. Render and commit active native plug-in processing to audio before using the background subproject renderer.

## Steps

1. Open the parent. On desktop, choose **File > Insert subproject** and select the child project file. In the browser, choose **File > Subprojects**, select the child under **Project to insert or relink**, then choose **Insert subproject**.
2. The published mix appears on a new track. Open **File > Subprojects** to manage the link.
3. Select the link under **Linked subprojects** and choose **Open subproject** to edit the child. Save it, then return to the parent to hear the refreshed audio.
4. Choose **Pin current audio** to keep this revision, or **Make independent audio** to stop following the child.

## Check the result

The parent’s placement stays in position when the child updates. Play it after the refresh and check the beginning and end. A shorter child mix is padded with silence within the original published range.

## Limits and recovery

The published duration and channel layout remain fixed; insert another placement for a different range. A portable parent file includes the installed audio, but not the editable child project. Transfer the child separately. Choose **Relink to project file** on desktop or **Relink to selected project** in the browser. Cyclic links are refused.

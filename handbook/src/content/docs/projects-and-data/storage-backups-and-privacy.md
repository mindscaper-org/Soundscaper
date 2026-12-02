---
title: Storage, backups, and privacy
description: Understand local-first storage and protect projects from browser or device loss.
sidebar:
  order: 3
---

## What local-first means

Projects, recordings, and imported media are processed and stored on your
device. The editor does not require an account or synchronize projects to a
Soundscaper service.

On the web, audio and media use the browser's origin-private file system when
available, with IndexedDB fallbacks. Soundscaper requests persistent storage,
but the browser decides whether to grant it.

## Temporary projects

**Edit → Preferences → Advanced → Temporary data** controls the internal
working copies. **Maximum number of temporary projects** defaults to **10**.
The editor removes older closed copies beyond this limit. Open projects are
kept even when they exceed the limit. Clear the checkbox to keep all internal
projects. Exported `.sscape` and `.fscape` files are unaffected by this limit.

On desktop, **Temporary data folder → Browse** selects another storage
location. Restart the app to move the existing temporary-project library to
that location. Browser storage locations are managed by the browser.

Choose a local folder outside cloud sync for desktop working data, including
portable profiles. Network volumes and recognized sync folders are refused.
Save completed Scape archives to network or synced folders for sharing and
backups; do not synchronize the live application-data or temporary-data folder.
Custom sync configurations cannot all be detected, so check your sync settings.

## What can remove a project

- Clearing site data removes the browser's local project library.
- Private or restricted browser contexts can fall back to temporary memory.
- Browser quota and eviction policies remain authoritative.
- Removing desktop application data manually removes its local library.
- The temporary-project limit removes older closed working copies; export project files you want to retain.
- A device or storage failure can remove every local copy on that device.

Uninstalling a packaged desktop build is designed to preserve its library, but
that is not a backup strategy.

## Recover after a crash

The editor reopens its last completed local save. Edits schedule an autosave
after a short pause; changes that have not finished saving can be lost.

Soundscaper's ordinary audio recordings save checkpoints about every ten seconds.
After an interruption, **Interrupted recording** offers **Recover recording**
or **Discard recording**. Recovery puts the saved checkpoints back on their
tracks. The last unfinished checkpoint and audio waiting to be saved may be
missing. Closing the dialog keeps the saved audio; use **Record options →
Resolve interrupted recording** to reopen it. Editing remains blocked until
you choose. If storage damage makes the final saved checkpoint unreadable,
recovery keeps the intact prefix and reports the missing checkpoint. A gap
earlier in the recording requires further repair rather than silently shifting
the later audio. Loop recordings have the equivalent **Interrupted take recording**
choice for their persisted takes.

If a saved Soundscaper project cannot open, the editor offers **Project recovery**.
On desktop, **File → Project management → Recover a project** lets you select an
`.sscape` file and review the proposed repairs. In the browser, choose a working
copy and a retained version. Recovery creates a new project copy and preserves
the damaged original. A repair can remove unreadable media,
invalid clips or effects, and references to items that no longer exist. A
retained older version may preserve more work than repairing the latest one.
On desktop, recovery can also use up to 32 retained SQLite document snapshots
when a project body file is missing or damaged. The library catalog and startup
publication journal must still be readable.

Desktop working databases use rollback journaling. If startup reports an
existing `-wal` or `-shm` sidecar from an older build, opening stops before SQLite
can replay it. An interrupted write and a stale file restored by sync cannot
be distinguished reliably. Keep the complete working-data folder unchanged,
make a backup of it, and contact **Help → Support** for recovery assistance.
Do not delete sidecars to bypass the check: they may contain the latest edits.

These workflows recover data that remains readable in local storage. They do
not recover cleared storage or a failed device, and do not guarantee that a
save acknowledged immediately before a power failure reached the disk.

## Named session snapshots

In Soundscaper, choose **File → Session snapshots**, enter a name, and choose
**Create snapshot**. A snapshot keeps the arrangement, mix, effects, notes, and
other editing state at that moment. Select it from **Saved snapshots** and choose
**Restore snapshot** to return to that state. Restoring can be undone and keeps
your other snapshots. The same dialog lets you rename or delete snapshots.

Snapshots share the project's audio rather than copying it. Audio used only by
a snapshot stays available after you remove it from the current edit. Trimming
or consolidating media retains the source generation needed by older snapshots.
Snapshots survive local saves and travel inside exported `.sscape` project files.
You can keep up to 64 snapshots per project.

Snapshots belong to the same project and storage as the current edit. Keep a
separate project-file backup for device failure or cleared storage.

## Backup routine

At useful milestones and before clearing or migrating storage:

1. Wait for local saving to complete.
2. Export a Scape project file (`.sscape` or `.fscape`).
3. Export and play a rendered delivery.
4. Copy both to storage outside the editor's local data.

Use AUP4 in addition when Audacity interchange matters, not instead of the
Scape project copy.

## Sharing audio through audio.com {#sharing-audio-through-audiocom}

In Soundscaper, choose **Window → audio.com** to open the optional search and
upload panel. Connect your audio.com account to search published audio, listen
to previews, or upload audio files. The panel starts hidden and does not send
requests to audio.com just because the editor opens.

Expand **Upload to audio.com**, choose or drop supported audio files, then
choose **Publish** beside a queued file. Review the title, category, license,
visibility and download permission, and confirm that you have the rights to
share the audio. Soundscaper accepts files up to 100 MB through this panel.
Files begin unlisted with all rights reserved and downloads disabled.
Anyone with the link can listen to unlisted audio; it is not private.

The public audio.com API does not expose Audacity project upload or retrieval.
Sharing an audio file does not back up its editable project. Keep exporting
Scape and AUP4 files for project backups and interchange. The panel also does
not import transcoded previews as editable originals.

### Audiocity storage servers {#audiocity-storage-servers}

A self-hosted Soundscaper deployment can configure this panel to use an
Audiocity server instead. The panel names the server and shows its address
before you connect. Sign in with that server's account.

When the server advertises whole-file project storage, expand **Project
archives** to upload a standalone AUP3 or AUP4 export. Close the file in Audacity
first so its latest changes are saved in the file. Each upload creates a
separate stored project, up to 100 MB or the server's lower limit. Choose
**Refresh projects**, then **Download project** to retrieve a completed archive.
Open the downloaded file through **File → Open** to edit it.

This stores the selected exported file. It does not automatically save the
current editor project, merge edits, or retrieve Audacity's native block-based
cloud snapshots. Keep a local project backup and verify downloaded projects.

## Documentation-site privacy

This handbook is served as static files and uses browser-local search. The V1
site does not add an analytics service or an AI/search backend.

The full [Soundscaper and Framescaper privacy policy](https://soundscaper.org/privacy/en/)
also covers application delivery, device permissions, optional downloads,
desktop update checks, and Framescaper Web VCR connections.

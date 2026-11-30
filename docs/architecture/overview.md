# Architecture and maintainability

The Vite entry selects a product from `src/soundscaper/` or `src/framescaper/`.
Both products depend on shared code in `src/common/`; the editor domain lives in
`src/common/editor/`, while React presentation belongs in its `ui/` directory.

## Shared module ownership

The shared source modules have independent ownership within the existing npm
project and lockfile:

| Module | Owner and boundary |
| --- | --- |
| `src/common/foundation/` | Cancellation and closed-value validation leaves, with no application dependencies. |
| `src/common/imaging/` | Image signatures, admission and animation topology, LUT parsing, linear color grading and mask rasterization. Timeline orchestration remains in the editor. |
| `src/common/media/` | Byte streams, content integrity and IndexedDB request/transaction/cursor primitives. Database schemas, project publication and PCM interpretation remain with their owners. |
| `src/common/scape/` | Archive byte access, ZIP admission, bounded envelopes, integrity and cancellation. The caller supplies family identity and document parsing through `ScapeFamilyCodec`. |
| `src/common/editor/` | Shared timeline editing and its existing presentation and composition layers. `timeline-audio` and `timeline-visual` are separate test owners within this retained source tree. |

[`config/module-policy.json`](../../config/module-policy.json) is the authority
for source ownership, public files, allowed module dependencies, owner test
targets, browser/product requirements and runtime inputs. The most specific
source prefix or explicit source file owns a path. Semantic owners are separate
from the Node runner's execution shards. Existing product applications remain
under `src/soundscaper/` and `src/framescaper/`.

`scripts/lib/module-test-suites.ts` derives a complete test inventory from those
owners, declared test rules and helper dependencies. One-owner Node suites and
cross-module integration suites retain their fixture inventories. Module checks,
CI prerequisite discovery and balanced execution consume the same inventory;
execution slots never change source ownership or coverage cohorts. Browser
workflows remain integration suites and are partitioned only after their project
has collected them. The four neutral modules have independent coverage at their
inherited editor floors. Legacy product and platform owners retain the complete
coverage fallback until independently qualified.

Extracted neutral modules may depend only on their declared neutral owners.
They must not import editor implementation, product applications, React UI or
Electron, including through types. Import a public owning file directly; do not
introduce broad barrels. Product state, family-specific codecs, presentation
decisions and platform services enter through narrow adapters. The timeline
Scape adapter supplies its existing document codec and file-size confirmation
port without making the generic container depend on the controller.

`npm run check:modules` validates these boundaries and is part of
`npm run check:architecture`. Legacy timeline and platform owners retain their
existing architecture rules while extraction continues. Declaring an owner does
not certify it for partial coverage: the manifest's `independent` flag requires
complete owned-source coverage at its inherited floors. Source moves retain
their original coverage cohort and chunk/startup budgets.

## Menu presentation

Menu explanations are rendered by `ui/MenuTooltipProvider.tsx` in a body portal
so scrolling menus cannot clip rich text or images. Menus pass a stable
`tooltipKey` through `ContextMenuItem`; custom menu controls use
`data-menu-tooltip-id`. The editor resolves those identities before localized
label aliases, preserving the different meanings of similarly named commands.
English purposes live in `i18n/editor-menu-tooltip-*-copy.ts` and the
`ui.menuTooltips` translation scope. Describe the operation’s useful result
instead of repeating its label. New dynamic entries need a stable purpose key;
rich content is supplied as React nodes, without HTML string injection.

## Control labels

Control captions use `ui/EditorControlLabel.tsx`, including the shared field
helpers, effect parameters, metadata and analysis readouts. Its stylesheet owns
the semibold weight and preserves localized sentence case, acronyms and units.
Keep control geometry and colors in feature styles; do not add weight, casing or
letter-spacing overrides to individual label layouts. Choice controls use the
same typography through the shared checkbox adapter and generator radio helper.

## Controller ownership

Stateful editor coordination belongs in strict TypeScript under
[`src/common/editor/controller/`](../../src/common/editor/controller/).
Controllers may depend on editor domain and platform adapters, but never on
React UI, including for types. Shared vocabulary belongs beside its owning
domain rather than under `ui/`, and production source never imports `tests/`.

Controller code is grouped by the task whose state or side effects it owns:

| Maintainer task | Owning domain | Boundary |
| --- | --- | --- |
| Run reports and transient or Vamp analysis | [`analysis`](../../src/common/editor/controller/analysis/) | Isolates track analysis on detached documents, owns progress/result publication, and validates worker results. |
| Prepare optional local assistance and publish reviewed results | [`assistance`](../../src/common/editor/controller/assistance/) | Owns selected-media preparation, model choice, review authority, semantic-index custody, and text-to-speech project services. |
| Capture media and recover or publish takes | [`capture`](../../src/common/editor/controller/capture/) | Owns Framescaper capture sessions, origin/write fences, Web VCR adaptation, and post-commit derivatives. |
| Coordinate clip and video edits | [`clip-video`](../../src/common/editor/controller/clip-video/) | Owns frame-canonical clip workflows, source reprobe, exact preview, committed time/pitch rendering, and video effects. |
| Assemble the controller and its public actions | [`composition`](../../src/common/editor/controller/composition/) | Wires domain ports, product policy, startup/disposal, snapshots, presentation state, and the action facade. |
| Mutate, save, open, lock, and retain documents | [`document`](../../src/common/editor/controller/document/) | Owns history, project mutation, sessions, saves, views, feature compatibility, annotations, folders, archives, and media consolidation or trim. |
| Apply clipboard and generator edits | [`edit`](../../src/common/editor/controller/edit/) | Owns paste policy and conversion plus generated-audio insertion. |
| Select, configure, and execute effects or macros | [`effects`](../../src/common/editor/controller/effects/) | Owns effect selection and controls, Audacity tools, spectral/audio processing, macro execution, and result writing. |
| Render and deliver project output | [`export`](../../src/common/editor/controller/export/) | Owns immutable export snapshots, audio/video strategies, presets, interchange, stem archives, and temporary output. |
| Import projects and media | [`import`](../../src/common/editor/controller/import/) | Owns project-bin import, linked-video relink, audio decoding, DAWproject/SESX, raw PCM, and Freesound ingest. |
| Read and persist editor preferences | [`preferences`](../../src/common/editor/controller/preferences/) | Owns setting persistence, preference actions, skin preview, and translation drafts. |
| Record audio and manage take cycles | [`recording`](../../src/common/editor/controller/recording/) | Owns recording state, routing/capture coordination, metering, sound activation, finalization, and take recovery. |
| Reuse controller-only primitives | [`shared`](../../src/common/editor/controller/shared/) | Provides lifecycle, owned-state, capacity, progress, deferred-facade, and transient-render contracts without becoming a second feature owner. |
| Read, retain, analyze, and present source media | [`source`](../../src/common/editor/controller/source/) | Owns source lifetime, chunk access, waveforms, time/pitch caches, visual sources, and application of a document to playback. |
| Coordinate tracks and audio production | [`track-audio`](../../src/common/editor/controller/track-audio/) | Owns track actions, derived-audio rewrites, take comping, audio warp, selection views, and mix/render planning. |
| Drive playback and transport state | [`transport`](../../src/common/editor/controller/transport/) | Owns playhead and transport state, playback preparation, meters, metronome, speed, and display toggles. |

A source file directly under one of these domains is public to the controller;
same-domain implementation belongs under `internal/`. The exact public inventory
and allowed runtime or type-only dependency directions live in
[`controller-domain-policy.json`](../../config/controller-domain-policy.json).
The architecture gate rejects undeclared domains and public modules, root source
files, barrels, new dependency directions, runtime upgrades of type-only edges,
and cross-domain imports of internal files. Consumers import the narrow owner
directly. After removing a direction, run
`npm run check:controller-domains:tighten` to claim it.

Container and standalone MIDI imports share stateless SMF channel routing,
destination handling and track preparation in the flat `midi-file-import-*.ts`
modules. The import and track-audio controllers consume these narrow owners;
their file-menu entry points defer loading so archive/MIDI parsing stays outside
the product startup graph.

Import production state uses the existing automation and mixer authorities.
`interchange-automation.ts` owns bounded unit conversion, origin clipping and
curve admission; `interchange-clip-envelope.ts` adapts that vocabulary to legacy
clip envelopes. `timeline-interchange-mix.ts` and `dawproject-import-finishing.ts`
materialize native graph identities before admitting send/effect addresses.
Format readers retain their own clock, parameter and processor semantics.
`interchange-effect-state.ts` only creates inert missing-effect records; foreign
state does not create an execution path. Both product constructors receive
explicit production state rather than trying to carry it through the V17
interchange foundation's legacy strip envelopes.

Domain compositions accept declared dependencies and return typed ports; the
composition root wires them without granting one domain mutable access to
another's state. The active document has one typed history owner in
[`document-state.ts`](../../src/common/editor/controller/document/document-state.ts),
and every project mutation goes through that owner. Recording and transport keep
separate writable state while the compatibility facade exposes stable read-only
views. Lazy export receives a bounded workspace projection rather than the whole
controller. Product-specific absence is represented by typed stand-ins chosen at
composition, not by casts or open string indexes.

[`index.js`](../../src/common/editor/index.js) and
[`facade.ts`](../../src/common/editor/facade.ts) form the curated external editor
facade; editor implementation modules may not import it. The architecture gate
also enforces this core-to-UI direction and rejects dependency cycles.

The rules live in `.dependency-cruiser.cjs`, and `npm run check:architecture`
cruises `src`, `desktop` and `native` -- all three, because `desktop/` is not
only the Electron main process. It is also where the renderer/main contracts and
the bundled stream parsers live, and browser code reads them. That boundary is
one-way and enumerated: `src/` may import the eight shared desktop modules named
at the top of the configuration and nothing else under `desktop/`, may not
import any desktop module that imports `electron`, and may not name `electron`
itself. `desktop/` and `native/` are held to the no-React and no-`tests/` rules
alongside `src/`.

Maintained sources are growth-frozen as soon as they reach the 550-line warning
band; browser specs enter their warning band at 750 lines.
`config/maintainability-allowlist.json` records those reviewed baselines
alongside the ratchets for legacy modules already over their hard ceiling. A
new file may not enter the warning band, and an existing file may not exceed its
recorded size. CI compares each warning-band file with its source at the revision
selected by `MAINTAINABILITY_BASE_REVISION`; local checks compare with `HEAD`, and
both follow Git renames. `npm run check:size:tighten` claims reductions and removes a
warning-band row after its file falls below its warning threshold.
`node scripts/check-file-size.mjs --warnings` lists the ratchets, and the
PostToolUse hook reports the applicable boundary during edits. The editor shell and
design-system stylesheet are already decomposed into focused modules; do not
rebuild either monolith.
`npm run check:architecture` enforces both dependency rules and
a 600-line default ceiling and an 800-line browser-spec ceiling.
`eslint-suppressions.json` similarly records exact
counts for pre-existing lint debt while leaving new violations unsuppressed.
The root `tsconfig.json` covers the application and is discovered by editors.
The other TypeScript projects live in `config/typescript/`, Electron packaging
configs in `config/electron/`, and specialized Playwright configs in
`config/playwright/`. The default Playwright config is at the root.
TypeScript linting resolves the strict projects and rejects floating or
misused promises; Node's test-registration function is the sole known-safe
promise-returning call.

Use the [development testing guide](../development/testing.md) to choose focused
checks and prepare the owner's full-suite command. Agents run focused checks
and hand off full suites with the absolute path of their worktree. Browser
tests remain a separate CI job so their diagnostics can be retained without
obscuring fast structural failures.

The production Vite build in `vite.config.mjs` uses ordered semantic chunk groups
for React and the design system, editor engine, storage/model, controller/core,
timeline, shell, and remaining vendor code. Keep a module in the narrowest owning group and
verify the resulting dependency DAG before changing those priorities. The build
fails when any emitted JavaScript chunk exceeds 500,000 bytes; split ownership
instead of raising that ceiling. Its startup check also rejects a static import
path from either product's bootstrap chunk back to itself after chunks are emitted.

Startup graph ceilings live in `config/startup-graph-budgets.json`. Each build
prints observed requests and bytes per graph and writes
`.startup-graph-report.json` beside the bundle. Run
`npm run check:startup-graph:tighten` after a build to claim a smaller
initial-page graph. Product byte and request ceilings remain stable maxima,
paired with measured editor-loading progress. Raising a ceiling requires a
deliberate edit with its reason recorded in that register.

Product module substitutions are checked by `npm run typecheck:products`, which
runs TypeScript over Soundscaper and Framescaper in both browser and desktop
compositions. Its compiler host and Vite resolve substitutions by the imported
source file's path, so another directory's same-named file cannot be replaced
accidentally. This checks arguments and results at the actual consumer, including
dynamic imports.
Disabled implementations retain their owning module's type contract through
explicit type-only imports. The ordinary source check still checks the default
graph, and export-parity tests guard substitution coverage.
The Soundscaper editor uses the Tracktion project request contract in
`src/soundscaper/tracktion-project-contract.ts`. The browser worker owns the
WASM Edit and commits project revisions with their media in IndexedDB. The
renderer reads the saved names for the project chooser and starts the worker
after a project is selected. The browser stores immutable WAVs in separate
records and publishes changes to the Edit, media references, and generation in
one IndexedDB transaction. Older saved projects with embedded WAVs move to the
same layout on their next save.

On desktop, the Electron main process owns file selection and publication. The
shared Soundscaper editor uses the main-owned v1 SQLite Project Library for
working documents, revision recovery, and publication. After a handshake through
the sandbox preload, the renderer reconciles saved documents with its local
store. It adopts projects saved locally by earlier Tracktion desktop builds on
first connection. Local projects and Recover a project are under File → Project
management. The browser uses its local project store for the same actions.

A normal desktop launch uses the existing Soundscaper Chromium origin and
partition. The desktop storage bootstrap locates their IndexedDB and OPFS data
and the associated SQLite library, including Linux XDG and portable locations.
An explicit user-data directory selects a separate Tracktion test or development
profile with its own library.
The desktop Project Bin's Link WAV command uses the existing linked-original
registry. A reopened project acquires an exact-revision, owner-scoped range
lease for each linked WAV it needs. The renderer stages the timeline audio for
Tracktion while the original stays on disk at its linked location.
File → Open and operating-system opens use the same workspace project importer.
The main process retains shell requests until the editor can claim an open.
The editor reads the selected file through a bounded capability, including
external media verified against the selected Scape archive.
File → Save and Save As use the desktop atomic publisher. The main process
records the verified file identity and publication baseline in the existing
profile, then restores the association when the project reopens. Saving to a
file that has changed on disk requires choosing a destination again.
Closing the window or quitting waits for the editor's active-work checks and
its Save, Discard, or Cancel decision. An approved close drains the desktop
services and releases the project library before process exit.

The Tracktion utility process supervises the native peer, which owns the Edit,
audio transport, and render. The desktop plug-in processes handle scanning,
effects, and analyzers. Framescaper uses its own desktop Project Library and
audio-device helper.

Soundscaper mounts the shared timeline and workspace in both builds. The desktop
stage check and browser smoke both exercise this workspace. Its Play
and Play Selection commands stage the supported document and source audio in a
temporary Tracktion Edit. Desktop streams through the native peer, and the
browser uses the WASM worker and its AudioWorklet. The timeline, clip and
Project Bin auditions, and mix rendering require Tracktion. Unsupported
projects or ranges surface an error in the editor. Cut preview and
pitch-preserving playback read Tracktion-rendered PCM.
The Soundscaper product build excludes the shared Web Audio timeline renderers,
the live playback graph builder, and its clip, loop, and scrub scheduling paths.
Soundscaper also excludes the Web Audio project effect loader and its Audacity,
standard, band dynamics, Auto-Tune, and parallel stack worklets. The selection
Parametric EQ preview loads its own processor for interactive audition.
Track and PCM sink methods dispatch through the installed Tracktion renderer.
The desktop playback adapter streams the document and canonical float WAVE
media into main-owned scratch storage in bounded chunks. Playback with external
plug-in state bodies uses the authenticated project archive. The converter
reads the upload by range and releases it after opening the Edit.
Cancellation and renderer replacement retire the desktop upload and its files.
Browser playback and mix rendering pass a compact PCM Blob to the worker for
range reads. Larger uploads use leased origin-private scratch storage when
available. The worker reserves
exact file sizes and limits resident media per Edit to 128 MiB within the
512 MiB Wasm heap. When a project exceeds the resident media budget, JUCE reads
stored PCM and generated SoundFont and FM sources through read-only virtual WAVE
files. Tracktion reads bounded ranges from the editor's source providers and
runs the playback graph. The worker binds each virtual file to its owning Edit
and releases the source lease when that Edit closes. Cancellation releases
temporary archives and unpublished Edits.
Long browser mixes reach the encoder in bounded PCM packets. When the browser
can reserve a temporary WAVE file, Tracktion writes it with 64-bit WasmFS
offsets, and the encoder reads bounded ranges. When file reservation fails,
Tracktion's render task writes consecutive planar PCM
packets to a shared buffer. The reader copies and releases each packet before
the renderer reuses its slot. The same detached Edit runs throughout the render.
Deliveries that need the full mix for loudness measurement collect Tracktion's
PCM within the offline channel-buffer budget.
Temporary playback and render Edits include clips placed from the Project Bin.
Playback includes tracks from every timeline sequence on Soundscaper's project
sample clock. Audio delivery stages only its owning sequence and the media its
render snapshot references. A mastering order selects the sequence it belongs to.
Tracktion playback and delivery Edits carry native audio and MIDI clip group IDs.
On MIDI tracks with clip gain, envelopes, fades, or inserts, each clip sums
its Tracktion oscillators before applying gain, fades, and one clip effect
rack. The track effects and mixer routes receive the combined clips and
their effect tails. The envelope and fades use the authored source position
so cropping the render preserves their shape.
The saved Soundscaper document
retains the bin and each clip's provenance. Repeated playback of the same
document snapshot reuses the session. Play Selection temporarily overrides the
saved loop and caps the Tracktion graph's output at the selection's exclusive
end frame, accounting for graph latency. Dragging the playhead uses the same
bounded transport for short scrub auditions and leaves the cursor paused at
the last dragged position. Tracktion renders independent clip pitch changes
with its stretch proxy and checks that the playback graph can read that proxy
before starting the audition. The clip's formant option enables compensation
in the bundled Signalsmith stretcher. MIDI clips with that transform pass their
synthesized source through the same proxy and keep their score editable.
Varispeed applies the transport rate after the independent clip transform.
Play selected frequencies uses the
same time bound and adds a filter to Tracktion's final device output stage.
The filter is scoped to audition playback and leaves the Edit and offline
render graph unchanged. For supported varispeed playback, the temporary Edit
scales clip timing, fades, automation, and loop marks. Tracktion resamples
the clips, and the editor maps the playback clock back to the original
timeline. For supported pitch-preserving playback, the render includes the
mix and its audible tail. Tracktion stretches the stereo mix with Signalsmith
before the editor schedules the prepared audio on the original timeline.

The Loop Length control stages one Tracktion wave clip with a source loop
and a phase relative to that loop. The repeat uses the selected source span,
including its reversed orientation and linked rate, and keeps the authored
total clip length. Varispeed derives the phase from the output sample clock
and interpolates across the wrap. The renderer reads bounded source windows
regardless of the number of repeats. Independent pitch and pitch-preserving
stretch use a Tracktion proxy for one period. Clips with the same source
window and stretch settings can share it across lengths and starting phases.
The playback graph applies the transport rate to that rendered period.

The existing metronome toggle controls Tracktion's click node during native
playback. The Edit's tempo sequence maps musical and sample-locked tempo
changes and bar-anchored time signatures onto Tracktion's denominator beats.
The click uses that sequence on the same sample clock as the audio, including
rate changes and loop wraps. Playback volume scales the final listening
signal, including the click. Both settings are transient and offline renders
use the project's own mixer settings.

For supported projects, Cut Preview stages a disposable
Edit with audio from the uppermost selected track and its mixer routes.
It leaves clip groups out of that Edit so Tracktion can split the selected audio.
Tracktion removes the gap before a single render, so effects and automation
follow the joined audio.
The existing transport plays the rendered buffer and maps its playhead back
to the original timeline before and after the cut. The existing editor
continues to own document editing, storage, and recording. It also plans
and publishes audio exports.

Opening a Soundscaper family-v1 `.sscape` or `.scape` archive creates a separate
Tracktion Edit. The converter verifies the Scape document and audio digests,
streams canonical PCM into owned WAVs, and maps supported clips, strip settings,
group assignments and auxiliary sends into Tracktion state. Musical audio
clips that play at their source duration resolve against the project tempo map.
Sample-based and beat-based hold
automation for gain and pan, and linear pan automation, use native curves on
the converted track and bus faders. Beat-linear pan curves include points at
tempo changes to preserve their slope in musical time. Supported legacy MIDI
scores open as inline Tracktion notes and channel controllers with its built-in
oscillator instrument. The converter verifies the archived fallback
PCM and stages WAVs only for sources used by audio clips or retained as ordinary
media. On desktop the user selects the parent directory for the copy. In the
browser the converted Edit opens unsaved and uses the ordinary project-library
Save action. Unsupported editing and routing state cause conversion to fail
before the open Edit changes.

Browser Tracktion ZIP import and export share a 65 MiB file size limit and a
64 MiB uncompressed limit for the Edit, metadata, and referenced media. Export
checks those entries before compression and checks the ZIP before publishing.
Individual browser WAV imports are limited to 16 MiB. The browser engine starts
with 128 MiB of shared WebAssembly memory and can grow up to 512 MiB.
Closing a browser project releases the worker when its heap grew and its audio
clipboard is empty. A worker carrying copied audio stays available for paste
into the next project.

Soundscaper named session snapshots live in `metadata.sessionSnapshots` as bounded
editing states, without project identity or media bodies. The enclosing document
owns one source inventory. Snapshot source IDs are retention roots, independently
of ordinary revision pruning. A source rewrite retains the previous descriptor
under an inventory alias pointing at the existing immutable media; per-snapshot
bindings preserve its logical source IDs. Restore uses the normal undoable command
and keeps the other alternatives. Scape import rebinds each snapshot against that
shared inventory, including freeze authority, transcript/TTS bodies and native
plug-in state. These alternatives share the project's storage and lifetime.

Track playlists replace only their audio arrangement. A camera link survives
recall when its picture partner still shares the same range and media lane group;
otherwise recall retires that link and leaves picture placement intact. Replacing
linked audio requires the picture track to be unlocked if its link must change.
Tracktion playback and export stage the active arrangement after either recall.
The temporary archive omits inactive playlists, named snapshots, and media
held solely by those alternatives.

The project library is the working/recovery copy. General's Saving preference
controls separate publication to an opened or explicitly saved Scape file:
automatic file saving defaults off on desktop and on in browsers. Internal
library autosaving remains enabled. Controller `project.save()` persists library
state; the File menu and native Save command use `project.saveFile()` to publish
a separate Scape file. The document file-saving owner compares a content
fingerprint with the last successfully published file, independently of
the library's dirty state. Desktop retains opaque original-file capabilities
and persists path/identity associations exclusively in main; renderer restart
restores permission only if the exact original remains current. File writes
use the existing atomic publisher and refresh permission after commit. Browser
file handles require granted write permission; download-only contexts retain
internal saves and offer an explicit export.
Collision and recovery copies choose their own destination when first saved.
Desktop Open Recent reopens Scape files using main-owned opaque references in
the desktop profile. Explicit Scape recovery starts with a file picker. The
temporary catalog remains available for working-copy and crash recovery.

Desktop close prompts default on and enumerate every open writable project.
Save and canceled/failed picker results are awaited before allowing shutdown;
discard decisions apply only after all projects accept closing. Renderer loss
or replacement retires unconfirmed close requests and their pending quit intent.
Shell project opens awaiting workspace admission return to the main-process queue
when their renderer retires. The replacement renderer gets a fresh read capability.
The temporary project limit defaults to ten and prunes oldest closed copies
under their project locks and exact-current deletion. Open projects can exceed the limit.
The native folder picker checks for existing destination conflicts before saving
a temporary root selection. The closed library moves on the next startup, with
another conflict check before migration. If preflight refuses a fresh
selection or its location becomes unsupported, startup cancels that choice,
reports the cause, and opens the current library.
If the selected directory is missing, unwritable, or locked before migration
starts, startup continues with the current library and keeps the pending move.
Windows tests this by opening a delete-on-close file under the selected root,
so its directory access controls are applied before a move is recorded.
Once the move may have started, startup requires the destination to be available
because the old location may contain only part of the library.
On Linux and Windows, a hard-link-capable destination can publish completed
copies from a private stage and use that stage to resume an interrupted move.
Startup upgrades from the former project library also register a private copy
stage when the destination supports hard links.

Desktop working storage is admitted before database open, profile startup, and
temporary-folder selection or migration. The database opener also checks storage
before creating a missing parent directory. Canonical paths must be on a
positively identified local volume and outside recognized cloud-sync roots. Linux admits
known local filesystem types; Windows probes drive type (including mapped
drives), and macOS queries the volume's local-resource flag. Unknown locality
fails closed. Symlinks are resolved for directory admission. Provider path
names, OneDrive environment roots, and Dropbox registrations detect common sync
configurations; arbitrary sync software and external mutation remain outside
this detection boundary. Save completed Scape archives for sharing or backup
instead of synchronizing working storage.

Both project catalogs and the delivery/native-services databases use DELETE
rollback journaling with FULL synchronous commits. The shared database opener
refuses existing WAL/SHM sidecars before SQLite construction, preserving both
main and sidecars for recovery review: a legitimate interrupted legacy WAL is
indistinguishable from a stale restored one. A clean, checkpointed legacy
database changes journal mode without changing schema or storage identity.
Hot rollback journals retain SQLite's normal crash recovery. Revision and
digest checks establish consistency, not freshness against a coherent rollback
of all stored state. These guards do not fence arbitrary same-user filesystem
writers or a volume that changes after admission.

Autosave retains an immutable document generation during its debounce and only
materializes the snapshot when saving starts. Preparation and persistence share
one failure boundary. Controller history compaction memoizes immutable past
snapshots with weak keys; the present is always recomputed because clipboard
roots can change without a document edit. The public document snapshot and
controller project getter expose detached, frozen views with stable identity for
each source revision. A writable project lock claims a durable write token;
autosave compares that token and the exact stored document in the same IndexedDB
transaction as publication. Lock recovery stays read-only if the stored document
changed while write access was unavailable. Desktop project libraries check the
same expected document and a main-owned writer token at the SQLite commit point;
an unchanged save checks both in main as well. Internal project publications that
replace the active revision refresh the autosave baseline before admitting the
next save.
Scape replacement imports hold that write authority through their exact-current
publication and rollback. A same-ID replacement installs the committed document
as fresh session history; rollback leaves staged assets intact if ownership has
changed and they may now be referenced by another writer.

An unchanged Scape file resumes its existing library project and session history.
Canonical document digests select this path; import rechecks equality after pending
edits are flushed and performs no project or media publication. Archive bodies are
verified against their descriptors and local audio or video before activation. A changed working
copy returns to the collision decision. Recovery and feature compatibility still
require their existing explicit choices.

Project startup, direct activation, recent projects, library opens, Scape archives,
and Audacity imports share one bounded recovery attempt. Cancellation,
lost ownership, inaccessible storage, and quota failures remain errors. Stored
document or media damage offers the existing recovery dialog for each current
open request without overwriting the damaged original. A failure before activation
retains the current workspace while the user chooses a new copy.
Startup uses an empty workspace and defers saving and maintenance while that
choice is pending.

Audacity project recovery tries live SQLite page chains when normal audio
reads fail. Its bounded asynchronous range reader excludes the freelist and
never guesses broken links. Readable PCM prefixes augment the ordinary recovery
inventory; unreadable tails remain timed silence in the existing compatibility
report. Import pulls recheck recovered block identity and keep one block cached.
The original selected file is never modified. Browser Files and desktop selected
range capabilities use the same worker path.

The Audacity recovery menu inspects the original native documents, full SQLite
integrity, referenced and unreferenced blocks, and named missing audio ranges
before importing. Its separate native-copy action is restricted to missing
blocks in an otherwise readable active document and intact database. It patches
only those block-ID bytes, retains the native dictionary and unrelated rows,
and verifies the private copy before publication. Editing-copy recovery remains
available for damage outside that narrower repair. Unsaved `.aup4unsaved`
projects are admitted and produce `.aup4` native copies in a separate save
destination.

Desktop selected Audacity files automatically inspect accompanying WAL/SHM
files. A nonempty WAL is copied with its main file into private scratch, checked
for frame identity and checksums, then checkpointed there. SHM is rebuilt in the
copy. Original identities are rechecked before admission, and the selected
capability owns scratch cleanup through release and renderer revocation. Recovery
save targets refuse the original input path and hard-link aliases. Browsers
continue to accept a single project file without companion discovery.

Legacy Audacity `.aup` Open admits `.au` blocks and external WAV or AIFF PCM
from the selected companion folder. Import can also receive the project and
its companion files as a batch. Alias matching uses only those selected files,
prefers matching directory suffixes, and rejects ambiguous originals. The
importer copies the exact frame range and channel of each alias into the clip
at the Audacity track rate. The resulting project owns the audio and travels
independently of the original files. Companion-folder Open uses only files
referenced by the project.

Normal import and recovery first retain all imported metadata. If native clip
XML exceeds the editor document node budget, they retry with the editable
audio, timing, envelopes, track state and project/track extensions. The
compatibility report identifies the omitted native-only clip XML and source
block-boundary hints. Writable Audacity imports also apply the existing Scape
binary limits to optional Audacity XML records and report any omissions.
Native plug-in state carried by Audacity is retained as a complete, inactive
XML record when it fits. The original Audacity file still holds every omitted
record.

Soundscaper Scape recovery reads the owning-family document through the bounded
archive reader, verifies its digest, and streams media verification before
proposing repairs. Missing media still counts toward archive entry and declared
expansion limits; missing or corrupt bodies are excluded from the repaired copy.
The ordinary importer validates the reconstructed document and retained assets
again and publishes under a fresh project identity. Recovery never replaces an
existing library project, relaxes archive layout or resource limits, or admits
foreign-family and future-version data as an editable owning-family document.

Long-source playback sends PCM packets and acknowledgments over a direct
worker-to-worklet MessageChannel. The main thread still serves storage reads and
transport control. Live playback prepares streamed clips within a five-second
lookahead, with at most eight preparations in flight; realtime rendering keeps
its eager preparation and completion barrier.

Connection recovery stays with the operation that owns its publication boundary.
Immutable linked-media ranges retry transient transport and filesystem errors
within cancellable deadlines; changed source identities, malformed ranges and
digest failures remain terminal. Whole-file verification can continue while
individual ranges make progress. Interactive playback preserves synchronization
by advancing through silence during underruns; a terminal source failure stops
the graph and reports its cause. Realtime rendering rejects missing source audio
before publishing output.

Online reads retry only while their response or complete downloaded media has
not been exposed to a consumer. Offline requests wait for a bounded reconnection
window before sending. Sent uploads and other mutations are never replayed
automatically after a lost acknowledgment: the server may have committed them,
so the existing error/retry flow requires refreshing remote state. Connection
and stream-idle deadlines release stalled requests, and cancellation observes
late replies without publishing stale results. Recovery diagnostics omit private
paths, media, credentials and request URLs.

Recording and capture share a lifecycle observer for transient track muting and
AudioContext interruption. A live track can recover without selecting another
device; an interrupted context attempts a bounded resume. Recording also bounds
missing input-channel delivery; ordinary digital silence never triggers loss.
Permanent loss ends the affected source and preserves valid captured prefixes,
including take-cycle PCM. Remaining routed inputs may continue. No recovery
opens a permission picker or changes the ten-second ordinary recording checkpoint
interval.

The opt-in [realtime stack worker backend](realtime-effect-workers.md)
defines a shared block pipeline and a bounded DSP worker pool for independent
effect stacks, including latency, automation, and buffer ownership requirements.

# Engineering documentation

This directory documents the contracts a maintainer needs to understand,
change, test, or release Soundscaper, Framescaper, Lightscaper, and Motionscaper. It is organized by task
and subject rather than by the order in which the software was implemented.

For product scope, status, and sequencing, use the
[Soundscaper and Framescaper roadmap](../roadmap.md) or the
[Lightscaper roadmap](../roadmap-lightscaper.md). The motion-graphics
program has its own [Motionscaper implementation order](development/motionscaper-implementation-order.md).
For end-user instructions, use the [handbook](../handbook/src/content/docs/index.md).
Completed work packets, dated implementation inventories, and superseded
qualification plans belong in Git history, not in the maintained documentation set.

## Understand or change the architecture

- [Architecture and maintainability](architecture/overview.md) explains source
  ownership, dependency directions, composition, and repository guardrails.
- [Lightscaper application boundaries](architecture/lightscaper.md) defines
  the separate photo application, catalog storage and history, shared image
  evaluation, and explicit product interchange.
- [Photo source preparation](architecture/lightscaper-import-preparation.md)
  defines bounded source admission, shared decoding, and immutable metadata facts.
- [Managed photo import](architecture/lightscaper-managed-import.md) defines
  original custody, publication, digest dedupe, and interruption recovery.
- [Photo library sessions](architecture/lightscaper-photo-library-session.md)
  defines bounded menu-owned browsing, import bridges, and resource lifetime.
- [Photo Develop workspace](architecture/lightscaper-develop-workspace.md)
  defines per-version history, scoped rendering, settings selection, and durable batch receipts.
- [Opt-in GPU Develop preview](architecture/lightscaper-develop-gpu-preview.md)
  defines native WB/tone execution, whole-recipe CPU fallback, bounded ownership and remaining GPU scope.
- [Full-resolution Develop inspection](architecture/lightscaper-develop-full-resolution-zoom.md)
  defines authenticated original reads, fixed render profiles and scoped zoom presentation.
- [Photo export sidecars](architecture/lightscaper-photo-export-sidecar.md)
  defines the versioned saved-recipe and metadata JSON projection beside rendered images.
- [Editable photo and still handoff](architecture/lightscaper-image-handoff.md)
  defines authenticated archive selection, native original verification and selected-library publication.
- [Shared Texture](architecture/video-texture.md)
  defines deterministic alpha-weighted medium-frequency luma contrast and shared render ownership.
- [Shared deterministic Grain](architecture/video-grain.md)
- [Shared RGB noise reduction](architecture/video-noise-reduction.md)
  defines reversible luma/chroma neighborhoods, integer process math and original-alpha transport.
- [Shared Dehaze process](architecture/video-dehaze.md)
  defines alpha-aware transmission, bounded white-atmosphere reconstruction and shared pixel ownership.
- [Shared post-crop vignette](architecture/video-post-crop-vignette.md)
  defines natural-stage coordinates, integer process math, and original-alpha transport.
- [Shared color grading wheels](architecture/color-grading-wheels.md)
  defines overlapping LGG authoring, the explicit scalar process and shared render ownership.
- [Develop split preview](architecture/lightscaper-develop-split-preview.md)
  defines the opted-in divider, matched viewports and joined presentation ownership.
- [Develop preset restore](architecture/lightscaper-develop-preset-restore.md)
  defines physical preset presence and archive restoration.
- [Develop presets during photo import](architecture/lightscaper-develop-import-presets.md)
  defines explicit preset selection and revision-fenced import preparation.
- [Opt-in photo import options](architecture/lightscaper-import-options-ui.md)
  defines authored drafts, explicit preset loading, and durable import acknowledgements.
- [Photo batch rename](architecture/lightscaper-batch-rename.md)
  defines bounded name plans and revision-fenced per-photo publication.
- [Bounded batch rename presentation](architecture/lightscaper-batch-rename-ui.md)
  defines explicit name previews, partial results and menu-owned inverse undo.
- [Photo catalog backup snapshots](architecture/lightscaper-catalog-backup.md)
  defines revision-fenced catalog enumeration and authenticated retained-original archive output.
- [Photo catalog archive V5](architecture/lightscaper-catalog-archive-v5.md)
  defines complete mixed recipe and immutable LUT transport, bounded private restoration and unchanged publication authority.
- [Catalog backup presentation and destination lifetime](architecture/lightscaper-catalog-backup-ui.md)
  defines menu-owned saving, joined cancellation, and final file delivery acknowledgements.
- [Large photo-library diagnostics](architecture/lightscaper-large-library-diagnostics.md)
  defines the pinned native catalog fixture and bounded import, scroll, filter, and search observations.
- [Disposable photo preview preparation](architecture/lightscaper-preview-preparation.md)
  defines shared resize recipes and bounded original-free preview bodies.
- [Photo catalog definitions](architecture/lightscaper-catalog-definitions.md)
  defines bounded hierarchy and collection commands, scalar pages, and revision fencing.
- [Retained-original photo regeneration](architecture/lightscaper-original-frame-regeneration.md)
  defines authenticated native decoding and callback-scoped pixel custody.
- [Shared HDR exposure merge](architecture/lightscaper-hdr-merge.md) defines
  canonical brackets, lossless generated Originals, scoped staging and guarded publication.
- [Photo preview cache ownership](architecture/lightscaper-preview-cache.md)
  defines disposable paired storage, bounded demand scheduling, and original-custody fences.
- [Lightscaper editor copy](architecture/lightscaper-editor-copy.md)
  defines the small English/German editor defaults and guarded locale-loading boundary.
- [Translation catalog build ownership](architecture/translation-catalog-build.md)
  defines bounded generated chunks with complete lazy-loaded catalog contents.
- [Photo preview presentation](architecture/lightscaper-preview-presentation.md)
  defines opt-in canvas surfaces, serial pixel custody and compound memory budgets.
- [Photo catalog query workflows](architecture/lightscaper-catalog-workflows.md)
  defines menu-owned search/sort/filter, bounded definition selectors and explicit index preparation.
- [Photo catalog organization](architecture/lightscaper-catalog-organization.md)
- [Photo library culling](architecture/lightscaper-culling.md)
- [Photo import settings and presets](architecture/lightscaper-import-settings.md)
  defines bounded display-name recipes, authored metadata, keyword admission and revision-fenced presets.
- [Managed SDR pixel grading](architecture/pixel-frame-managed-sdr-grade.md)
- [Photo catalog queries](architecture/lightscaper-catalog-query.md)
  defines global sort order, bounded sparse scans and resumable query index migration.
- [Time and media](architecture/time-and-media.md) defines canonical timing,
  edit, retime, proxy, and media-preservation contracts.
- [Production and rendering](architecture/production-rendering.md) covers
  parameter addressing, automation, mixer graphs, keyframes, transitions, and
  renderer-neutral output.
- [Native services](architecture/native-services.md) describes helper
  processes, pathless renderer bridges, native audio and plug-ins, media, and
  package admission.
- [Native WebM encoding](architecture/native-webm-encoding.md) describes the
  bundled VP8, VP9, and AV1 encoders, speed presets, and transparency checks.
- [Delivery and interchange](architecture/delivery-and-interchange.md) covers
  export plans, queues, reports, mastering, archives, and interchange formats.
- [Local assistance](architecture/local-assistance.md) explains the optional
  local-model runtime, consent, result, and publication boundaries.
- [Desktop codec providers](architecture/desktop-codec-providers.md) defines
  bundled, operating-system, and external FFmpeg provider selection.
- [Realtime effect workers](architecture/realtime-effect-workers.md) records
  the implemented parallel effect-stack execution contract.
- [MIDI playback](architecture/midi-playback.md) covers demand synthesis,
  seek-origin caches, instrument engines, and performance/audit commands.

### Current Photo processing and native storage

- [Lightscaper batch graphic export](architecture/lightscaper-batch-graphic-export.md)
- [Manual chromatic aberration correction](architecture/lightscaper-chromatic-aberration.md)
- [Lightscaper Current Develop conformance](architecture/lightscaper-current-conformance.md)
- [Manual defringe](architecture/lightscaper-defringe.md)
- [Current Develop combined RAW qualification](architecture/lightscaper-develop-full-stack-current.md)
- [Frame image brush authoring](architecture/lightscaper-frame-brush-authoring.md)
- [Temporary Frame image mask presentation](architecture/lightscaper-frame-mask-overlay.md)
- [Gradient local adjustments](architecture/lightscaper-gradient-local-adjustments.md)
- [Manual lens distortion](architecture/lightscaper-lens-distortion.md)
- [Lightscaper library debug soak](architecture/lightscaper-library-debug-soak.md)
- [Lightscaper linear working frames](architecture/lightscaper-linear-working.md)
- [Native retained Original repair](architecture/lightscaper-native-original-repair.md)
- [Native Photo filesystem and folder grants](architecture/lightscaper-native-photo-filesystem.md)
- [Native Photo library scopes](architecture/lightscaper-native-photo-library-scopes.md)
- [Native managed Photo media](architecture/lightscaper-native-photo-media.md)
- [Native Photo Original loading](architecture/lightscaper-native-photo-original-loading.md)
- [Native Photo RAW process service](architecture/lightscaper-native-photo-raw-service.md)
- [Native Photo LUT and brush resources](architecture/lightscaper-native-photo-resources.md)
- [Native selected Photo Session ownership](architecture/lightscaper-native-photo-session-lease.md)
- [Native Photo Session transport](architecture/lightscaper-native-photo-session-protocol.md)
- [Native Photo settings](architecture/lightscaper-native-photo-settings.md)
- [Native Photo storage](architecture/lightscaper-native-photo-storage.md)
- [Current native-depth Develop proxies](architecture/lightscaper-native-proxy.md)
- [Current native raster export](architecture/lightscaper-native-raster-export.md)
- [Manual optical vignette](architecture/lightscaper-optical-vignette.md)
- [Lightscaper output color profiles](architecture/lightscaper-output-color-profiles.md)
- [Range local adjustments](architecture/lightscaper-range-local-adjustments.md)
- [Lightscaper RAW decoding and Current workflow](architecture/lightscaper-raw-decoder.md)
- [Editable RAW image handoff](architecture/lightscaper-raw-image-handoff.md)
- [RAW highlight recovery foundation](architecture/lightscaper-raw-recovery.md)
- [Current RAW source processing](architecture/lightscaper-raw-source-processing.md)
- [Single-photo background export](architecture/lightscaper-single-export-queue.md)


## Develop and test

- [Development testing](development/testing.md) covers focused checks, CI
  shards, browser setup, and worktree-specific test handoff from agents.
- [Control-surface implementation plan](development/control-surfaces.md) defines
  the MCU/HUI work packets, device and automation boundaries, and EUCON
  feasibility gates for post-1.0 Soundscaper.
- [CV/gate implementation guide](development/cv-gate.md) defines MIDI-to-CV
  sequencing, dedicated voltage outputs, calibration, return recording, and
  hardware qualification for post-1.0 Soundscaper.
- [Ambisonics implementation guide](development/ambisonics.md) defines first-,
  second-, and third-order formats, DSP, monitoring, persistence, delivery, and
  acceptance gates for post-1.0 Soundscaper.
- [Beat slicing and gap smoothing implementation guide](development/beat-slicing.md)
  defines rigid slice timing, source-handle repair, coordinated microphone
  edits, preview/history, and acceptance gates for post-1.0 Soundscaper.
- [Editor and handbook localization](development/localization.md) explains
  translation ownership, regeneration, and language publication.
- [Source graphs](development/source-graphs.md) generates focused dependency
  views for local development.
- [End-to-end coverage](development/end-to-end-coverage.md) explains how Node
  and browser coverage is captured and combined.
- [Quality diagnostics](development/quality-diagnostics.md) defines correctness
  thresholds, performance observations, workflow assertion limits, and how budgets change.
- [Editor performance](development/performance.md) records scaling behavior,
  profiling methods, regression checks, and correctness guardrails.
- [Smaller performance candidates](development/performance-candidates.md)
  records areas needing representative profiles before implementation.
- [Editing performance boundaries](development/editing-performance-opportunities.md)
  records remaining optimization opportunities and the contracts they must preserve.

- [Building the managed Lightscaper desktop package](development/lightscaper-desktop.md)

## Operate and release

- [Lightscaper and Motionscaper web deployment](operations/product-web-cutover.md)
  covers the Pages projects, apex domains and launch checks.
- [Motionscaper release preparation](operations/motionscaper-release.md) describes
  its own tag, package, quality and exact-artifact Pages publication gates.

- [Release process](operations/release.md) separates automated evidence,
  optional owner QA, and the owner's release decision.
- [Desktop signing and notarization](operations/signing.md) covers the external
  credentials and first-candidate workflow.
- [Desktop installers](operations/desktop-installers.md) describes the optional
  FFmpeg components, package-manager setup, and Debian recommendations.
- [Windows enterprise deployment](operations/windows-enterprise-deployment.md)
  covers MSI deployment, Group Policy restrictions and launch preference presets.
- [Microsoft Store AppX packaging](operations/microsoft-store-appx.md) covers
  optional Windows package builds, Store identity, and installed-package qualification.
- [Build local-model runtimes](operations/local-models/build-runtimes.md),
  [publish local models](operations/local-models/publish.md), and
  [run real-model tests](operations/local-models/nightly-tests.md) cover the
  model runtime lifecycle.
- [Reproduce model conversions](operations/local-models/conversion-reproduction.md)
  records the pinned conversion protocol.
- The optional owner checklists are separate for
  [Soundscaper](operations/qa/soundscaper.md) and
  [Framescaper](operations/qa/framescaper.md).

## Review policy and compliance

- [Production threat model](policies/security.md) is the narrative security
  authority paired with the machine-readable security matrix.
- [Production licensing and provenance](policies/licensing.md) defines source,
  notice, redistribution, and corresponding-source requirements.
- [Project compatibility](policies/project-compatibility.md) defines readable
  project families, preservation, fallbacks, and migration behavior.
- [Licensing review checklist](policies/licensing-checklist.md) is the owner's
  release worksheet.

## Work on product features

- [Speech declipping](features/speech-declipping.md) covers optional VoiceFixer
  restoration, signal geometry and model admission.

- [Nested subprojects](features/nested-subprojects.md) covers saved-project links,
  automatic proxy refresh, dependency admission, and portable audio behavior.
- [Timecode synchronization](features/timecode-synchronization.md) covers MTC/LTC
  send and receive, transport chasing, routing, and device-session lifetime.

- [Match EQ and voice profiles](features/match-eq.md) covers reference learning,
  portable profiles, target analysis, audition, and editable corrections.
- [EBU EAR speaker rendering](features/ebu-ear.md) covers authored ADM speaker
  export, layouts, admission, worker isolation and source reproducibility.
- [Automatic phase correction](features/automatic-phase-correction.md) covers
  fixed stereo alignment, analysis admission, and preview/publication behavior.
- [Automatic dialogue alignment](features/automatic-dialogue-alignment.md) covers
  acoustic matching, pitch-preserving rendering, private review and aligned copies.
- [Automatic microphone-bleed reduction](features/automatic-microphone-bleed-reduction.md)
  covers joint dialogue analysis and editable, non-destructive clip gain envelopes.
- [Legacy Cool Edit / Audition SES import](features/legacy-ses-import.md) covers
  binary layouts, media access, and compatibility limits.
- [Native Pro Tools import](features/pro-tools-import.md) covers PTS/PTF/PTX
  audio edits, bounded binary parsing, media access, and the reference audit.
- [Hindenburg session import](features/hindenburg-import.md) covers NHSX audio
  edits, media access, conversion reports and pinned format evidence.
- [REAPER project import](features/reaper-import.md) covers RPP audio edits,
  active takes, media access and explicit conversion limits.
- [Desktop Blender integration](development/desktop-blender.md) covers track-list
  export, add-on installation, and live audio updates in Blender.
- [Framescaper capture](features/framescaper-capture.md) covers permission,
  durability, recovery, publication, and privacy.
- [Framescaper Web VCR](features/framescaper-web-vcr.md) covers the isolated
  desktop guest and its cropped capture path.
- [Framescaper image media](features/framescaper-images.md) defines current
  image import behavior and the remaining format boundary.

### Motion graphics

- [Motionscaper 2.5D rendering contract](development/motionscaper-2-5d-rendering.md).
- [Motionscaper → After Effects development exchange](development/motionscaper-ae-export.md).
- [Motionscaper AE scalar expression mapping](development/motionscaper-ae-expressions.md).
- [Motion to After Effects complete rendered transfer](development/motionscaper-ae-render-transfer-qualification.md).
- [Motionscaper AE scene transfer qualification](development/motionscaper-ae-scene-qualification.md).
- [Motionscaper AE editable shape staging](development/motionscaper-ae-shape-qualification.md).
- [Motionscaper AE editable text staging](development/motionscaper-ae-text-qualification.md).
- [Motionscaper After Effects bridge](development/motionscaper-after-effects-bridge.md).
- [Direct After Effects format research](development/motionscaper-aep-native-format-research.md).
- [Motionscaper composition link foundations](development/motionscaper-composition-links.md).
- [Desktop saved Motionscaper links](development/motionscaper-desktop-saved-links.md).
- [Native Motionscaper Save publication](development/motionscaper-native-save-publication.md).
- [Linux packaged qualification gate](development/motionscaper-linux-ci-qualification.md).
- [Motionscaper native delivery](development/motionscaper-native-delivery.md).
- [Packaged Motionscaper file launch qualification](development/motionscaper-native-launch-qualification.md).
- [Packaged Motionscaper scene qualification](development/motionscaper-native-scene-qualification.md).
- [Motionscaper platform qualification](development/motionscaper-platform-qualification.md).
- [Motionscaper final validation status](development/motionscaper-final-integration-validation.md).
- [Motionscaper candidate package route](development/motionscaper-preview-release.md).
- [Framescaper successor native composition delivery](development/motionscaper-successor-native-delivery.md).
- [Motionscaper sustained CPU workload](development/motionscaper-sustained-workload.md).
- [Motionscaper sustained browser and native qualification](development/motionscaper-sustained-browser-native-qualification.md).
- [Motionscaper tracking contracts](development/motionscaper-tracking.md).

## Look up evidence and reference material

- [audio.com native project sync](research/audio-com-project-sync.md) records
  the authorization scopes, metadata/block wire format, and adapter boundary.
- [Audacity effect parameters](reference/audacity-effect-parameters.md) records
  the AUP4 parameter audit.
- [Interchange conformance](reference/interchange-conformance.md) explains the
  independent readers and schemas used for validation.
- [Bundled codec corresponding source](reference/bundled-codec-corresponding-source.md)
  gives exact rebuild and replacement instructions.
- [Local-model provenance](reference/local-model-provenance.md) records the
  evidence required before a model can be offered.
- The dereverberation record is split into the
  [current design](research/dereverberation/overview.md),
  [empirical bake-off](research/dereverberation/bakeoff.md), and
  [ONNX conversion record](research/dereverberation/onnx-conversion.md).

## Consult durable decisions

- [CorridorKey license](<decisions/CorridorKey License.md>) contains the retained
  model license text.
- [Family-v1 project baseline](decisions/project-family-v1.md) records the
  independent Soundscaper and Framescaper baseline freeze.
- [Product origins and handoff](decisions/product-origins.md) records the
  separate-origin cutover and permanent editable-copy transfer route.

## Maintaining this directory

Keep current behavior and stable design constraints here. Put status and future
ordering in a roadmap, user workflows in the handbook, executable truth in
source and machine-readable registers, and one-off implementation narration in
the commit or pull request that performed the work. Keep ongoing bug-hunt,
test-review, and performance work logs under ignored `private/`. Completed
audits, batch inventories, measurements, and validation logs belong in Git
history; keep reusable profiling tools and regression tests with their owners.
Preserve release, provenance, and compliance evidence in its established registers.
Before removing a record, move any open work or durable design constraint into
the relevant guide or roadmap.

Policy paragraphs bounded by `policy-narrative` comments are generated; never
edit them by hand. Bindings live in `scripts/lib/policy-narratives.mjs`. Edit
the owning register field, then run `node scripts/sync-policy-narratives.mjs`.
When register prose duplicates a narrative document, add a binding rather than
maintaining a second hand-written paragraph.

The legacy FFmpeg manifest pins its corresponding-source descriptor, the
**Retained legacy FFmpeg WebAssembly publication and audit tooling** section of
`THIRD_PARTY_LICENSES.md`, CORS configuration, and FFmpeg publication policy.
After changing those inputs, run `node scripts/repin-runtime-evidence.mjs` and
commit the refreshed byte lengths, SHA-256 pins, and integrity payload digest
with the edit; never hand-edit those pins. The notice section includes its
heading and ends before the next level-two heading, with trailing whitespace
replaced by one newline. General policy documents, matrices, `.gitattributes`,
and other notice sections do not require repinning. The audit validates the
relevant FFmpeg policy entries and LF rules directly. Use
`node scripts/repin-runtime-evidence.mjs --check` to verify pins without writing.

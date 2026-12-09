/* SPDX-License-Identifier: AGPL-3.0-only */

import type { FoundationRuntimeConsumerSurface } from './foundation-runtime-consumer-evidence.ts';
export { FOUNDATION_RUNTIME_CONSUMER_SURFACES } from './foundation-runtime-consumer-evidence.ts';
export type { FoundationRuntimeConsumerSurface, FoundationRuntimeConsumerEvidence } from './foundation-runtime-consumer-evidence.ts';

export interface FoundationRuntimeProjectionBoundary {
	readonly boundary: string;
	readonly file: string;
	readonly root: boolean;
	readonly delegate: string | null;
	readonly guardsBrand: boolean;
}

export interface FoundationRuntimeShieldedOwner {
	readonly file: string;
	readonly surfaces: readonly FoundationRuntimeConsumerSurface[];
}

export interface FoundationRuntimeTimingReaderExclusion {
	readonly file: string;
	readonly entryPoint: string;
	readonly reason: string;
}

export interface FoundationRuntimeProjectionImporterExclusion {
	readonly file: string;
	readonly reason: string;
}

/** Projection adapters admitted by the WP-0.2 shield audit. */
export const FOUNDATION_RUNTIME_PROJECTION_BOUNDARIES: readonly FoundationRuntimeProjectionBoundary[] = deepFreeze([
	{ boundary: 'resolveTimelineAnnotationRegionRange', file: 'src/common/editor/controller/document/internal/annotations/timeline-annotation-region-range.ts', root: false, delegate: 'resolveSelectionRange', guardsBrand: false },
	{ boundary: 'resolveSelectionRange', file: 'src/common/editor/selection-range.ts', root: false, delegate: 'clipContentRange', guardsBrand: false },
	{ boundary: 'clipContentRange', file: 'src/common/editor/clip-content-range.ts', root: false, delegate: 'projectedClipContentRange', guardsBrand: false },
	{ boundary: 'projectedClipContentRange', file: 'src/common/editor/clip-content-range.ts', root: false, delegate: 'resolveRuntimeClipProjection', guardsBrand: false },
	{ boundary: 'resolveRuntimeClipProjection', file: 'src/common/editor/runtime-clip-projection.ts', root: true, delegate: null, guardsBrand: false },
	{ boundary: 'clipTimePitchPlaybackProjection', file: 'src/common/editor/clip-time-pitch-playback-projection.ts', root: false, delegate: 'resolveRuntimeClipProjection', guardsBrand: false },
	{ boundary: 'resolveTimePitchPlaybackProject', file: 'src/common/editor/clip-time-pitch-playback-projection.ts', root: false, delegate: 'resolveRuntimeProjectProjection', guardsBrand: false },
	{ boundary: 'resolveRuntimeTrackProjection', file: 'src/common/editor/runtime-clip-projection.ts', root: true, delegate: null, guardsBrand: false },
	{ boundary: 'resolveProjectBinAudioPreviewClip', file: 'src/common/editor/controller/import/internal/project-bin/project-bin-runtime.ts', root: false, delegate: 'resolveRuntimeClipProjection', guardsBrand: false },
	{ boundary: 'projectBinReplacementShortensClip', file: 'src/common/editor/controller/import/internal/project-bin/project-bin-runtime.ts', root: false, delegate: 'resolveRuntimeClipProjection', guardsBrand: false },
	{
		boundary: 'projectForAudioGeneratorCommands',
		file: 'src/common/editor/controller/edit/internal/generator-project-view.ts',
		root: false, delegate: 'projectForRuntimeConsumers', guardsBrand: false,
	},
	{
		boundary: 'resolveRuntimeProjectProjection',
		file: 'src/common/editor/runtime-clip-projection.ts',
		root: true,
		delegate: null,
		guardsBrand: false,
	},
	{
		boundary: 'projectForRuntimeConsumers',
		file: 'src/common/editor/project-current-runtime.ts',
		root: false,
		delegate: 'resolveRuntimeProjectProjection',
		guardsBrand: true,
	},
	{
		boundary: 'runtimeProject',
		file: 'src/common/editor/video-timeline.js',
		root: false,
		delegate: 'resolveRuntimeProjectProjection',
		guardsBrand: true,
	},
	{
		boundary: 'runtimeProject',
		file: 'src/common/editor/clip-spreadsheet.ts',
		root: false,
		delegate: 'projectForRuntimeConsumers',
		guardsBrand: false,
	},
	{
		boundary: 'ensureRuntimeProject',
		file: 'src/common/editor/video-export.js',
		root: false,
		delegate: 'resolveRuntimeProjectProjection',
		guardsBrand: true,
	},
	{
		boundary: 'ensureRuntimeProject',
		file: 'src/common/editor/video-caption-cues.ts',
		root: false,
		delegate: 'resolveRuntimeProjectProjection',
		guardsBrand: true,
	},
	{
		boundary: 'createVideoKeyframeExportInventory',
		file: 'src/common/editor/video-keyframe-export-inventory.ts',
		root: false,
		delegate: 'exportRuntimeProject',
		guardsBrand: false,
	},
	{
		boundary: 'exportRuntimeProject',
		file: 'src/common/editor/video-keyframe-export-inventory.ts',
		root: false,
		delegate: 'resolveRuntimeProjectProjection',
		guardsBrand: true,
	},
	{
		boundary: 'loadProject',
		file: 'src/common/editor/engine/project-loading.ts',
		root: false,
		delegate: 'resolveTimePitchPlaybackProject',
		guardsBrand: false,
	},
	{
		boundary: 'projectDurationFrames',
		file: 'src/common/editor/project.js',
		root: false,
		delegate: 'projectForRuntimeConsumers',
		guardsBrand: false,
	},
]);

/** Files that own the raw-project boundary for every WP-0.2 consumer surface. */
export const FOUNDATION_RUNTIME_SHIELDED_OWNERS: readonly FoundationRuntimeShieldedOwner[] = deepFreeze([
	{ file: 'src/common/editor/midi-file-delivery-report.ts', surfaces: ['interchange'] },
	{ file: 'src/common/editor/ui/workspace/midi-panel-projection.ts', surfaces: ['timeline'] },
	{ file: 'src/common/editor/controller/source/clip-time-pitch-service.ts', surfaces: ['playback'] },
	{ file: 'src/common/editor/controller/source/internal/processed-spectrogram-pcm.ts', surfaces: ['waveform'] },
	{ file: 'src/common/editor/controller/clip-video/clip-time-pitch-render-service.ts', surfaces: ['composition'] },
	{ file: 'src/common/editor/controller/clip-video/internal/clip-source-preview-project.ts', surfaces: ['preview'] },
	{ file: 'src/common/editor/controller/clip-video/internal/clip-normalization-controls.ts', surfaces: ['composition'] },
	{ file: 'src/common/editor/controller/clip-video/internal/clip-source-preview-controls.ts', surfaces: ['preview'] },
	{ file: 'src/common/editor/controller/clip-video/internal/clip-normalization-render.ts', surfaces: ['composition'] },
	{ file: 'src/common/editor/commands/clip-join-availability.ts', surfaces: ['timeline'] },
	{ file: 'src/common/editor/ui/workspace/WorkspacePanelContent.jsx', surfaces: ['timeline'] },
	{ file: 'src/common/editor/controller/track-audio/internal/selected-track-content-range.ts', surfaces: ['navigation'] },
	{ file: 'src/common/editor/ui/timeline/TrackControls.jsx', surfaces: ['navigation'] },
	{ file: 'src/common/editor/clip-spreadsheet.ts', surfaces: ['timeline', 'composition'] },
	{ file: 'src/common/editor/controller/track-audio/internal/audio-warp/audio-warp-composition.ts', surfaces: ['composition'] },
	{ file: 'src/common/editor/controller/import/internal/project-bin/project-bin-runtime.ts', surfaces: ['preview', 'composition'] },
	{ file: 'src/common/editor/controller/import/internal/project-bin/project-bin-preview-project.ts', surfaces: ['preview'] },
	{ file: 'src/common/editor/controller/import/internal/project-bin/project-bin-replacement-service.ts', surfaces: ['composition'] },
	{ file: 'src/common/editor/project-bin-video-replacement.ts', surfaces: ['composition'] },
	{ file: 'src/common/editor/ui/workspace/project-bin-video-preview-model.ts', surfaces: ['preview'] },
	{ file: 'src/common/editor/ui/workspace/useProjectBinPresentation.ts', surfaces: ['preview'] },
	{ file: 'src/common/editor/ui/workspace/project-bin-warp-ranges.ts', surfaces: ['waveform'] },
	{ file: 'src/common/editor/engine/project-loading.ts', surfaces: ['playback'] },
	{ file: 'src/common/editor/engine/project-refresh-playback.ts', surfaces: ['playback'] },
	{ file: 'src/common/editor/export.js', surfaces: ['audio-export'] },
	{ file: 'src/common/editor/ui/export-dialog-embedded-chapters.ts', surfaces: ['audio-export'] },
	{ file: 'src/common/editor/controller/edit/internal/label-service.ts', surfaces: ['interchange'] },
	{ file: 'src/common/editor/controller/export/video-export-source-inventory.ts', surfaces: ['video-export'] },
	{ file: 'src/common/editor/controller/export/audio-export-source-inventory.ts', surfaces: ['audio-export'] },
	{ file: 'src/common/editor/controller/export/blender-publication.ts', surfaces: ['audio-export'] },
	{ file: 'src/common/editor/export-clip-boundaries.ts', surfaces: ['audio-export'] },
	{ file: 'src/common/editor/export-clips.ts', surfaces: ['audio-export'] },
	{ file: 'src/common/editor/export-chapters.ts', surfaces: ['audio-export'] },
	{ file: 'src/common/editor/controller/track-audio/internal/freesound-clip-upload-materializer.ts', surfaces: ['audio-export'] },
	{ file: 'src/common/editor/aup4-export.js', surfaces: ['interchange'] },
	{ file: 'src/common/editor/aup4-annotation-interchange.ts', surfaces: ['interchange'] },
	{ file: 'src/common/editor/midi-project-source-projection.ts', surfaces: ['interchange'] },
	{ file: 'src/common/editor/controller/track-audio/mix-render-model.ts', surfaces: ['audio-export'] },
	{ file: 'src/common/editor/controller/track-audio/internal/mix-render/mix-render-transcripts.ts', surfaces: ['composition'] },
	{ file: 'src/common/editor/controller/track-audio/internal/stereo-track-render-range.ts', surfaces: ['audio-export'] },
	{ file: 'src/common/editor/timeline-annotation-riff-interchange.ts', surfaces: ['interchange'] },
	{ file: 'src/common/editor/project-attribution-report.ts', surfaces: ['interchange'] },
	{ file: 'src/common/editor/controller/export/interchange-export-action.ts', surfaces: ['interchange'] },
	{ file: 'src/common/editor/controller/import/internal/dawproject/dawproject-service.ts', surfaces: ['interchange'] },
	{ file: 'src/common/editor/controller/effects/internal/nyquist/nyquist-host-service.ts', surfaces: ['interchange'] },
	{ file: 'src/common/editor/controller/effects/internal/nyquist/nyquist-label-projection.ts', surfaces: ['interchange'] },
	{ file: 'src/common/editor/controller/effects/internal/macro/macro-script-host.ts', surfaces: ['composition'] },
	{ file: 'src/common/editor/controller/edit/generator-service.ts', surfaces: ['composition'] },
	{ file: 'src/common/editor/controller/edit/internal/labeled-audio-silence.ts', surfaces: ['composition'] },
	{ file: 'src/common/editor/controller/composition/controller-project-queries.ts', surfaces: ['composition'] },
	{ file: 'src/common/editor/controller/effects/internal/effect-audio-service.ts', surfaces: ['audio-export'] },
	{ file: 'src/common/editor/controller/effects/internal/nyquist/nyquist-generated-audio-service.ts', surfaces: ['composition'] },
	{ file: 'src/common/editor/video-export.js', surfaces: ['video-export'] },
	{ file: 'src/common/editor/video-caption-cues.ts', surfaces: ['video-export'] },
	{ file: 'src/common/editor/video-keyframe-export-inventory.ts', surfaces: ['video-export'] },
	{ file: 'src/common/editor/video-source-time.ts', surfaces: ['preview'] },
	{ file: 'src/common/editor/ui/video-keyframe-offline-video-export.ts', surfaces: ['video-export'] },
	{ file: 'src/common/editor/video-timeline.js', surfaces: ['preview', 'composition', 'transition', 'navigation'] },
	{ file: 'src/common/editor/project.js', surfaces: ['navigation'] },
	{ file: 'src/common/editor/controller/track-audio/internal/clip-selection-navigation-service.ts', surfaces: ['navigation'] },
	{ file: 'src/common/editor/clip-content-range.ts', surfaces: ['navigation'] },
	{ file: 'src/common/editor/audacity-shortcut-actions/item-navigation-geometry.ts', surfaces: ['navigation'] },
	{ file: 'src/common/editor/ui/timeline/useTimelineViewportModel.js', surfaces: ['timeline'] },
	{ file: 'src/common/editor/ui/framescaper-edit-control-menu-model.ts', surfaces: ['timeline'] },
	{ file: 'src/common/editor/ui/linked-audio-recovery-menu-model.ts', surfaces: ['timeline'] },
	{ file: 'src/common/editor/ui/regular-interval-dialog-defaults.ts', surfaces: ['timeline'] },
	{ file: 'src/common/editor/controller/document/project-visual-service.ts', surfaces: ['waveform'] },
	{ file: 'src/common/editor/ui/inspector/ClipPropertiesPanel.tsx', surfaces: ['timeline'] },
	{ file: 'src/common/editor/ui/inspector/ClipSourceMonitorPanel.tsx', surfaces: ['waveform'] },
	{ file: 'src/common/editor/transcript-editing.ts', surfaces: ['timeline'] },
]);

/** Exact non-consumer readers co-located with a shield owner. No wildcard exclusions are admitted. */
export const FOUNDATION_RUNTIME_TIMING_READER_EXCLUSIONS: readonly FoundationRuntimeTimingReaderExclusion[] = deepFreeze([
	{
		file: 'src/common/editor/transcript-editing.ts', entryPoint: 'projectWords',
		reason: 'This downstream helper receives the resolved project and indexed runtime clips from transcriptEditingProject before mapping source words through warp, reversal and loop timing.',
	},
	{
		file: 'src/common/editor/midi-file-delivery-report.ts', entryPoint: 'midiFileDeliveryReport',
		reason: 'The delivery report reads only the supplied MIDI document event extents directly; authored project clip timing is resolved by the separately registered addClipPitchOmissions helper.',
	},
	{
		file: 'src/common/editor/ui/workspace/midi-panel-projection.ts', entryPoint: 'createMidiPanelPlayheadProjector',
		reason: 'The piano-roll playhead mapper receives the selected clip from resolveMidiPanelClip and converts its resolved programme geometry to source-note coordinates without reading persisted clip timing.',
	},
	{
		file: 'src/common/editor/ui/workspace/midi-panel-projection.ts', entryPoint: 'midiPanelClipResize',
		reason: 'The piano-roll resize adapter receives the clip already resolved by resolveMidiPanelClip and converts source editor gestures to command coordinates; the owning mutation port preserves canonical musical authority.',
	},
	{
		file: 'src/common/editor/midi-project-source-projection.ts', entryPoint: 'sourceProjector',
		reason: 'The private source mapper receives the resolved clip from midiClipOccurrences before converting source frames through its warp, reversal or loop period into delivered project positions.',
	},
	{
		file: 'src/common/editor/export-chapters.ts', entryPoint: 'annotationBoundaries',
		reason: 'Marker chapter boundaries read sample fields only after the separate maintained timeline annotation projection; they consume projected annotations rather than persisted clip timing.',
	},
	{
		file: 'src/common/editor/controller/clip-video/clip-time-pitch-render-service.ts', entryPoint: 'fingerprintClip',
		reason: 'The private async ownership fingerprint retains the command projection and original clip coordinates so a tempo or source-window edit retires a pending render; it intentionally does not replace canonical edit settings with the playback-only scalar.',
	},
	{
		file: 'src/common/editor/audacity-shortcut-actions/item-navigation-geometry.ts', entryPoint: 'itemNavigationMoveFrame',
		reason: 'Native item movement applies one signed whole-sequence-frame step to persisted sequence placement, while ordinary and musical sample placements come from the helper-owned clip projection; this prevents nearest-frame destination rounding from making opposite keys drift.',
	},
	{
		file: 'src/common/editor/audacity-shortcut-actions/item-navigation-geometry.ts', entryPoint: 'itemNavigationClipGeometry',
		reason: 'Contextual item movement converts exact authored visual sequence boundaries through the owning sequence clock, delegates musical geometry to its registered projection helper, and preserves sample-authoritative legacy clips without using native visual audio aliases.',
	},
	{
		file: 'src/common/editor/clip-content-range.ts', entryPoint: 'clipContentRange',
		reason: 'Track and clip selection convert authored visual sequence boundaries through the exact owning sequence clock, delegates musical sample geometry to its registered projection helper, and reads legacy sample-authoritative clips directly; image and generator leaves have no audio source coordinates to project.',
	},
	{
		file: 'src/common/editor/controller/effects/internal/macro/macro-script-host.ts', entryPoint: 'projectFrames',
		reason: 'The private extent reducer receives the already-resolved project from requireProject before the program selection reader derives its sample-frame range.',
	},
	{
		file: 'src/common/editor/ui/workspace/project-bin-video-preview-model.ts', entryPoint: 'projectBinVisualDurationFrames',
		reason: 'Image, still, and generator cards read their authored sequence-frame count and explicitly convert that extent at the primary sequence clock; these leaves have no legacy audio or video runtime timing aliases to project.',
	},
	{
		file: 'src/common/editor/ui/workspace/project-bin-video-preview-model.ts', entryPoint: 'retimePreview',
		reason: 'Private retimed preview helper runs after the registered bin preview projection boundary and intentionally binds persisted sequence/source frame ordinals to the authenticated source timing view; the authored retime curve is evaluated before drawable source timestamps are presented.',
	},
	{
		file: 'src/common/editor/clip-spreadsheet.ts', entryPoint: 'rowsForProject',
		reason: 'Private table projection receives the resolved project captured by getClipSpreadsheetRows or planEdits before converting sample coordinates into spreadsheet seconds.',
	},
	{
		file: 'src/common/editor/clip-spreadsheet.ts', entryPoint: 'planClip',
		reason: 'Private edit planner receives the resolved project and clip owned by planEdits after its registered runtime projection boundary; persisted musical anchors remain command-owned.',
	},
	{
		file: 'src/common/editor/video-timeline.js', entryPoint: 'resolvePreparedCompositionIntervals',
		reason: 'Private downstream interval helper receives the projected project from resolveVideoCompositionIntervals or the captured createVideoTimelineResolver boundary before comparing clip endpoints; it never accepts an unprojected public input.',
	},
	{
		file: 'src/common/editor/video-export.js',
		entryPoint: 'firstVisibleTimelineVideo',
		reason: 'Private downstream helper; every call passes the runtimeProject captured by a registered video-export boundary.',
	},
	{
		file: 'src/common/editor/timeline-annotation-riff-interchange.ts',
		entryPoint: 'createRiffAnnotationImport',
		reason: 'RIFF import creates new persisted sample-authoritative coordinates and does not consume resolved runtime timing.',
	},
]);

/** Non-shield importers discovered beside the owned consumer and boundary files. */
export const FOUNDATION_RUNTIME_PROJECTION_IMPORTER_EXCLUSIONS: readonly FoundationRuntimeProjectionImporterExclusion[] = deepFreeze([
	{
		file: 'src/common/editor/generator-selection-admission.ts',
		reason: 'Generator admission asks the registered clip-range helper for sample bounds to reject disjoint selections before DSP; it consumes no playback or delivery projection.',
	},
	{
		file: 'src/common/editor/controller/composition/internal/transcript-speaker-split.ts',
		reason: 'The speaker split planner imports only the projection type and receives clip geometry resolved by the transcript action before building edit commands.',
	},
	{
		file: 'src/common/editor/engine/cut-preview.ts',
		reason: 'The Cut Preview cache checks the brand of the project already admitted by the engine before retaining rendered PCM. The engine owns project projection and renders each preview range.',
	},
	{
		file: 'src/common/editor/labeled-audio-regions.ts',
		reason: 'The labeled edit adapter resolves musical label tracks before deriving command ranges; it consumes label regions for edit planning rather than runtime clip playback or media delivery.',
	},
	{
		file: 'src/common/editor/controller/clip-video/internal/clip/clip-property-service.ts',
		reason: 'The clip property adapter imports only the pitch-editing capability predicate from the time-pitch module; it admits authored edit commands and invokes no runtime projection boundary.',
	},
	{
		file: 'src/common/editor/controller/track-audio/internal/midi-warp-note-growth.ts',
		reason: 'The MIDI authoring helper extends a validated source warp and resolves its new persisted extent for one atomic edit; it consumes no media or delivery range and delegates delivery to the registered MIDI source projection.',
	},
	{
		file: 'src/common/editor/controller/track-audio/midi-service.ts',
		reason: 'MIDI note authoring resolves clip geometry to trim, move and render edits while preserving canonical musical authority; delivery is owned by the separately registered MIDI source projection.',
	},
	{
		file: 'src/common/editor/commands/timeline-annotation-add-batch.ts',
		reason: 'The annotation command adapter checks a branded transaction draft, restores authoritative annotations, and reconciles ordered additions through the existing command admissions; it is not a runtime playback or media consumer.',
	},
	{
		file: 'src/common/editor/interchange-multicamera-delivery.ts',
		reason: 'The shared exchange adapter imports only the owning runtime project type for its injected product projection port; it delegates the selected active-angle projection and reports group identities without reading clip timing coordinates.',
	},
	{
		file: 'src/common/editor/controller/edit/internal/generator-channel-groups.ts',
		reason: 'The signal width allocator imports only generator projection types and groups selected track identities by source channel count; it executes no clip timing reads or runtime media projection.',
	},
	{
		file: 'src/common/editor/controller/edit/internal/labeled-audio-silence-removal.ts',
		reason: 'The downstream audio-only removal planner receives the resolved generator command project from labeled-audio-silence; it preserves that projection brand while suppressing A/V peer expansion before the existing disjoint range command planner.',
	},
	{
		file: 'src/common/editor/controller/recording/internal/ordinary-recording-recovery-target.ts',
		reason: 'Recording recovery builds one atomic command publication, comparing resolved command clip placement to avoid attaching a checkpoint twice; its authored result is reconciled by the owning product command runtime rather than consumed for playback.',
	},
	{
		file: 'src/common/editor/controller/shared/frozen-track-edit-command.ts',
		reason: 'The edit reconciliation adapter previews a command in its resolved command projection only to determine surviving track membership before retiring an unusable freeze; it consumes no runtime media timing.',
	},
	{
		file: 'src/common/editor/export-span-markers.ts',
		reason: 'The per-output marker adapter imports only the runtime project type and delegates each range to createRiffAnnotationExport, whose registered boundary owns all project timing reads.',
	},
	{
		file: 'src/common/editor/controller/edit/internal/generator-range-replacement.ts',
		reason: 'The downstream replacement helper imports only generator projection types and receives the resolved command project from prepareGeneratorCommand; it plans existing range commands without crossing a runtime media boundary.',
	},
	{
		file: 'src/common/editor/clip-silence-regions.ts',
		reason: 'The scanner imports only the runtime project type and receives resolved clip geometry from the clipboard command owner before inspecting immutable source PCM.',
	},
	{
		file: 'src/common/editor/clip-silence-warp-projection.ts',
		reason: 'This downstream warp scanner imports only the runtime project type; its clip has already crossed the command projection boundary before native silence boundaries are carried through the authored warp evaluator.',
	},
	{
		file: 'src/common/editor/controller/edit/internal/clipboard-edit-service.ts',
		reason: 'The edit service imports only the runtime project type for its silence scanner and consumes the resolved command project provided by document composition.',
	},
	{
		file: 'src/common/editor/commands/project-source-bin-runtime.js',
		reason: 'The bin replacement command resolves its verified replacement template to populate command-domain video aliases before normalizing the persisted result; it is an edit reconciliation adapter rather than a runtime media consumer.',
	},
	{
		file: 'src/common/editor/controller/composition/internal/mixer-parameter-actions.ts',
		reason: 'The mixer parameter gesture adapter locates master, track, group, or send values in the owned runtime project view; it reads strip gain and pan authority without consuming any clip timing coordinates.',
	},
	{
		file: 'src/common/editor/video-keyframe-export-frame-source.ts',
		reason: 'The immutable export snapshot preserves an existing runtime-projection brand after inheriting exact folder media state; projection and timing consumption remain owned by the upstream keyed-export inventory.',
	},
	{
		file: 'src/common/editor/ui/workspace/video-preview-focused-project.ts',
		reason: 'The focused sequence adapter scopes an already resolved preview and preserves its runtime brand and folder media state. It selects authored sequence identity without reading legacy clip timing aliases or creating a new timing projection.',
	},
	{ file: 'src/common/editor/controller/composition/controller-options.ts', reason: 'Controller options use type-only projection imports to declare selected product consumer ports; this module executes no timing reads.' },
	{ file: 'src/common/editor/controller/import/project-bin-types.ts', reason: 'The bin declares authored clip and project input ports through type-only imports; it does not read transient clip coordinates.' },
	{
		file: 'src/common/editor/audio-warp-clip-authority.ts',
		reason: 'Warp authoring snapshots resolved clip geometry into immutable stale-edit authority; it is a persisted edit adapter rather than a runtime media consumer.',
	},
	{
		file: 'src/common/editor/audio-warp-clip-edit.ts',
		reason: 'Warp trim and split authoring resolve persisted clip boundaries before deriving exact child maps; they do not create a playback projection.',
	},
	{
		file: 'src/common/editor/controller/document/project-runtime.ts',
		reason: 'The default controller runtime binds command and presentation projections as edit adapters; selected product authority supplies the same closed surface.',
	},
	{
		file: 'src/common/editor/commands.js',
		reason: 'The command transaction brands a verified transient draft and is an edit adapter rather than a runtime consumer.',
	},
	{
		file: 'src/common/editor/commands/frame-resource-command-v2.ts',
		reason: 'The current Frame command adapter projects a fully admitted persisted project for the shared mutation transaction, then reconciles and validates its persisted result; it serves edit reconciliation rather than runtime media consumption.',
	},
	{
		file: 'src/common/editor/commands/mutation-transaction.ts',
		reason: 'The shared mutation transaction verifies and brands a caller-owned command draft before applying registered edit handlers; it is not a runtime media consumer.',
	},
	{
		file: 'src/common/editor/commands/track-lock-admission.ts',
		reason: 'The command invariant compares protected resolved timing across transient and persisted authority domains; it does not serve runtime media consumers.',
	},
	{
		file: 'src/common/editor/commands/video-retime-preservation-admission.ts',
		reason: 'The command invariant compares protected curve geometry across transient and persisted authority domains; it does not serve runtime media consumers.',
	},
	{
		file: 'src/common/editor/commands/range-runtime.js',
		reason: 'Range commands preserve and rebrand transient command projections before persisted-authority reconciliation.',
	},
	{
		file: 'src/common/editor/commands/shared-runtime.js',
		reason: 'Shared command helpers resolve individual clips while converting command results between runtime and wire domains.',
	},
	{
		file: 'src/common/editor/commands/video-keyframes-runtime.ts',
		reason: 'Keyframe command mutation checks the transient command-projection brand only to mark ordered carrier ownership; it is an edit adapter rather than a runtime media consumer.',
	},
	{
		file: 'src/common/editor/commands/video-keyframe-segment-carrier.ts',
		reason: 'Keyframe segment preservation checks the transient command-projection brand and converts edit boundaries without becoming a playback or media consumer.',
	},
	{
		file: 'src/common/editor/commands/timeline-annotation-runtime.ts',
		reason: 'Timeline annotation command reconciliation restores authoritative wire coordinates from a branded command projection; it is an edit adapter rather than a runtime consumer.',
	},
	{
		file: 'src/common/editor/commands/timeline-annotation-ripple.ts',
		reason: 'Timeline annotation ripple verifies a branded command draft before staging authoritative-domain contraction; it is an edit adapter rather than a runtime consumer.',
	},
	{
		file: 'src/common/editor/commands/timeline-annotation-clipboard.ts',
		reason: 'Timeline annotation clipboard copy and paste restore authoritative coordinates and stage a complete projected command result; they are edit adapters rather than runtime consumers.',
	},
	{
		file: 'src/common/editor/frame-canonical-edge-trim-planner.ts',
		reason: 'The edge-trim command adapter requires an already-branded projection while planning authoritative frame-grid mutations; it does not create or consume a runtime playback projection.',
	},
	{
		file: 'src/common/editor/frame-canonical-clip-focus-step-request.ts',
		reason: 'The clip-focus step command adapter requires an already-branded projection while deriving one absolute adjacent-frame request from immutable linked video authority; it does not create or consume a runtime playback projection.',
	},
	{
		file: 'src/common/editor/frame-canonical-roll-ripple-trim-planner.ts',
		reason: 'The roll/ripple command adapter requires an already-branded projection while planning authoritative frame-grid mutations; it does not create or consume a runtime playback projection.',
	},
	{
		file: 'src/common/editor/frame-canonical-rate-stretch-planner.ts',
		reason: 'The rate-stretch command adapter requires an already-branded projection plus verified source timing while planning authoritative frame-grid mutations; it does not create or consume a runtime playback projection.',
	},
	{
		file: 'src/common/editor/frame-canonical-slip-slide-planner.ts',
		reason: 'The slip/slide command adapter requires an already-branded projection plus verified source timing while planning authoritative frame-grid mutations; it does not create or consume a runtime playback projection.',
	},
	{
		file: 'src/common/editor/frame-canonical-slip-slide-step-request.ts',
		reason: 'The slip/slide step command adapter requires an already-branded projection while deriving one absolute planner request from immutable frame authority; it does not create or consume a runtime playback projection.',
	},
	{
		file: 'src/common/editor/frame-canonical-slip-slide-pointer-request.ts',
		reason: 'The slip/slide pointer adapter requires an already-branded request-start projection plus verified source timing while capturing immutable gesture authority; it does not create or consume a runtime playback projection.',
	},
	{
		file: 'src/common/editor/controller/track-audio/internal/track-structural-operation-planner.ts',
		reason: 'The structural edit planner resolves clip placement while deriving one atomic alignment or sort command; it does not create or consume a runtime playback projection.',
	},
	{
		file: 'src/common/editor/project-feature-requirements.ts',
		reason: 'Owned feature-declaration reconciliation resolves a fallback target duration while validating persisted requirements.',
	},
	{
		file: 'src/common/editor/project-feature-video-clip-render-v1.ts',
		reason: 'Fallback relationship admission resolves canonical target geometry before creating its separate transient playback projection.',
	},
	{
		file: 'src/common/editor/project-command-projection.ts',
		reason: 'The command projection adapter explicitly converts between persisted authority and the runtime command surface.',
	},
	{
		file: 'src/common/editor/command-project-view.ts',
		reason: 'The command view owner constructs resolved timing and video sample-count aliases while preserving the remaining authored fields; persistence reconciliation belongs to project-command-projection.',
	},
	{
		file: 'src/common/editor/project-foundation-validation.ts',
		reason: 'Foundation validation intentionally resolves authoritative wire coordinates to prove bounds and derived equality.',
	},
	{
		file: 'src/common/editor/quality/m3-longform-editorial-workload.ts',
		reason: 'The deterministic qualification oracle resolves final clip positions only to compare persisted edit results against independently tracked expected coordinates; it is test workload construction rather than a runtime media consumer.',
	},
	{
		file: 'src/common/editor/controller/document/internal/subprojects/subproject-time-pitch.ts',
		reason: 'The subproject renderer passes its already-resolved project into this downstream cache-preparation helper; each clip receives the playback scalar before cache admission, while the registered renderer owns the runtime boundary.',
	},
	{
		file: 'src/common/editor/track-playlist-av-links.ts',
		reason: 'The playlist replacement adapter compares projected audio and picture ranges only to preserve or clear authored A/V link identities during command reconciliation; it does not produce playback or media output.',
	},
	{
		file: 'src/common/editor/controller/composition/internal/transcript-editing-actions.ts',
		reason: 'The transcript action controller uses the owned transcript timeline projection for selection, then resolves a command-only project for atomic deletion planning and commits through the persisted command boundary.',
	},
]);

function deepFreeze<Value>(value: Value): Readonly<Value> {
	if (!value || typeof value !== 'object') return value;
	for (const nested of Object.values(value)) deepFreeze(nested);
	return Object.freeze(value);
}

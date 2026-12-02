/* SPDX-License-Identifier: AGPL-3.0-only */

import { deepFreezeAuditSites } from './foundation-audit-site-freeze.ts';
import type { FoundationTimeConversionSite } from './foundation-time-conversion-audit.ts';

/** Source editor display and authoring share the owning project tempo and sample grid. */
export const FOUNDATION_TIME_CONVERSION_SOURCE_EDITOR_SITES: readonly FoundationTimeConversionSite[] = deepFreezeAuditSites([
	{
		id: 'aes31-export-timecode-origin',
		file: 'src/common/editor/aes31-export.ts',
		behavior: 'AES31 export resolves the project timecode origin to the nearest project sample before writing edit positions.',
		conversions: [{ helper: 'roundRational', policies: ['point'] }],
	},
	{
		id: 'soundcraft-import-timecode-origin',
		file: 'src/common/editor/soundcraft-import.ts',
		behavior: 'Soundcraft import rounds the exact rational session origin onto the project timecode frame grid.',
		conversions: [{ helper: 'roundRational', policies: ['point'] }],
	},
	{
		id: 'interchange-audio-fade-duration',
		file: 'src/common/editor/timeline-interchange-audio-controls.ts',
		behavior: 'Interchange fade durations resolve to nearest sample points before clamping to the clip duration; envelope points scale exactly from the interchange clock to nearest project samples.',
		conversions: [{ helper: 'roundRational', policies: ['point'] }, { helper: 'scaleSampleFrame', policies: ['point'] }],
	},
	{
		id: 'realtime-encoded-loop-length',
		file: 'src/common/editor/controller/export/internal/audio/audio-realtime-encoded-export.ts',
		behavior: 'Realtime loop export converts the authored duration to the captured sample clock using the nearest sample point.',
		conversions: [{ helper: 'scaleSampleFrame', policies: ['point'] }],
	},
	{
		id: 'timeline-interchange-video-source-extent',
		file: 'src/common/editor/controller/import/internal/interchange/timeline-interchange-video.ts',
		behavior: 'Decoded interchange video retains its exact native picture count and rounds the media duration to the nearest project sample for the source metadata sample clock.',
		conversions: [{ helper: 'roundRational', policies: ['point'] }],
	},
	{
		id: 'dawproject-midi-metadata-source-clock',
		file: 'src/common/editor/dawproject-midi-metadata.ts',
		behavior: 'DAWproject MIDI metadata maps each original note endpoint, stop and message position through the exact original-to-destination sample-rate ratio and rounds once to its nearest native source sample.',
		conversions: [{ helper: 'roundRational', policies: ['point'] }],
	},
	{
		id: 'timeline-interchange-import-clocks',
		file: 'src/common/editor/timeline-interchange-project.ts',
		behavior: 'Timeline imports round absolute clip endpoints and marker positions to nearest sequence and source frames; offline source extents round outward to enclose every referenced edit.',
		conversions: [{ helper: 'roundRational', policies: ['point', 'enclosingEnd'] }, { helper: 'scaleSampleFrame', policies: ['point'] }],
	},
	{
		id: 'fcpxml-import-sequence-origin',
		file: 'src/common/editor/timeline-interchange-fcpxml-import.ts',
		behavior: 'FCPXML imports resolve the exact rational sequence timecode origin once to its nearest sequence frame before constructing the editable timeline.',
		conversions: [{ helper: 'roundRational', policies: ['point'] }],
	},
	{
		id: 'otio-import-sequence-origin',
		file: 'src/common/editor/timeline-interchange-otio-import.ts',
		behavior: 'OpenTimelineIO imports resolve the rational global start time once to its nearest sequence frame while retaining rational clip ranges for their owning source clocks.',
		conversions: [{ helper: 'roundRational', policies: ['point'] }],
	},
	{
		id: 'timed-id3-delivery-milliseconds',
		file: 'src/common/editor/media-metadata-delivery.ts',
		behavior: 'Timed ID3 lyric onsets retain exact source-millisecond coordinates through selected source windows and declared mastering segments, then round once to the nearest physical-file millisecond after subtracting the source origin and adding the delivered segment origin.',
		conversions: [{ helper: 'roundRational', policies: ['point'] }],
	},
	{
		id: 'piano-roll-source-note-duration',
		file: 'src/common/editor/ui/workspace/PianoRollWorkspacePanel.tsx',
		behavior: 'The source-local musical clock retains fractional project-frame positions while choosing a note length; the final authored note rounds once to its nearest native source sample.',
		conversions: [{ helper: 'secondsToSampleFrame', policies: ['point'] }],
	},
	{
		id: 'capture-native-audio-data-clock',
		file: 'src/common/editor/controller/capture/internal/browser/framescaper-audio-data-frame-clock.ts',
		behavior: 'Native AudioData timestamp deltas round once to the nearest observed native block interval to locate loss across queued delivery. Exact source holes use the native discarded-block counter and fixed observed block size; timestamp jitter never manufactures or changes missing-sample counts.',
		conversions: [{ helper: 'roundRational', policies: ['point'] }],
	},
	{
		id: 'midi-file-emitted-clock',
		file: 'src/common/editor/midi-file-write-clock.ts',
		behavior: 'SMF export places each tempo at its nearest emitted PPQ tick, retains that exact integer-microsecond clock origin, and rounds note, event, signature and end-marker sample positions to the nearest tick of the actual emitted clock.',
		conversions: [{ helper: 'roundRational', policies: ['point'] }],
	},
	{
		id: 'midi-file-import-clock',
		file: 'src/common/editor/midi-file.ts',
		behavior: 'SMF import accumulates exact PPQ microsecond/tick numerators or SMPTE rational frame-rate/tick coordinates, including 30000/1001 fps, then rounds each note, event and conductor point once to its nearest destination sample.',
		conversions: [{ helper: 'roundRational', policies: ['point'] }],
	},
	{
		id: 'm4a-chapter-region-admission',
		file: 'src/common/editor/export-embedded-chapter-encoding.ts',
		behavior: 'M4A chapter admission uses the chapter resolver’s nearest-sample nominal endpoint when no actual rendered delivery length is supplied, so unsupported independent ends are refused against the same output clock.',
		conversions: [{ helper: 'scaleSampleFrame', policies: ['point'] }],
	},
	{
		id: 'source-selection-native-format-rewrite',
		file: 'src/common/editor/controller/effects/internal/source-editor-effects.ts',
		behavior: 'A source-format rewrite maps each selected native-frame boundary through its exact retained source-clock ratio and rounds once to the nearest destination source frame; inverse mappings preserve the selection through Undo and Redo.',
		conversions: [{ helper: 'roundRational', policies: ['point'] }],
	},
	{
		id: 'midi-loop-growth-source-phase',
		file: 'src/common/editor/controller/track-audio/midi-service.ts',
		behavior: 'Growing a MIDI loop period retains the same authored source phase by resolving its exact old/new source-to-period ratio once to the nearest loop-offset frame.',
		conversions: [{ helper: 'roundRational', policies: ['point'] }],
	},
	{
		id: 'midi-warp-note-growth-extent',
		file: 'src/common/editor/controller/track-audio/internal/midi-warp-note-growth.ts',
		behavior: 'MIDI note growth preserves authored warp anchors and rounds its positive final-segment continuation outward to the enclosing sample endpoint; musical extents retain exact rational beats.',
		conversions: [{ helper: 'roundRational', policies: ['enclosingEnd'] }],
	},
	{
		id: 'midi-source-warp-delivery',
		file: 'src/common/editor/midi-project-source-projection.ts',
		behavior: 'MIDI delivery retains continuous loop source-window ratios with exact integral cut boundaries, then maps source events through the authored warp and rounds musical beat positions and sample-domain warp offsets once to the nearest project sample.',
		conversions: [{ helper: 'beatToSampleFrame', policies: ['point'] }, { helper: 'roundRational', policies: ['point'] }],
	},
	{
		id: 'clip-source-ruler-musical-origin',
		file: 'src/common/editor/ui/inspector/clip-source-ruler-model.ts',
		behavior: 'Source ruler bars reset their label origin at the clip while project tempo and signature changes retain their exact sample positions in local and global views.',
		conversions: [{ helper: 'sampleFrameToBeat', policies: ['exact'] }, { helper: 'beatToSampleFrame', policies: ['point'] }, { helper: 'roundRational', policies: ['directional'] }],
	},
	{
		id: 'clip-source-stretch-marker-feedback',
		file: 'src/common/editor/ui/inspector/clip-source-stretch-feedback.ts',
		behavior: 'Prepared source stretch feedback resolves each authored musical warp anchor once to its nearest project sample before computing adjacent source-to-output speed and editable marker bounds.',
		conversions: [{ helper: 'beatToSampleFrame', policies: ['point'] }],
	},
	{
		id: 'subproject-render-output-extent',
		file: 'src/common/editor/controller/document/internal/subprojects/subproject-renderer.ts',
		behavior: 'Nested project renders enclose the complete source duration and effect tail at the delivery clock, then enclose the rendered media extent when returning to the project clock.',
		conversions: [{ helper: 'scaleSampleFrame', policies: ['enclosingEnd'] }],
	},
	{
		id: 'interchange-midi-tick-clock',
		file: 'src/common/editor/interchange-midi-clock.ts',
		behavior: 'MIDI interchange resolves rational clock positions to nearest integer event ticks once before authoring the standard MIDI stream.',
		conversions: [{ helper: 'roundRational', policies: ['point'] }],
	},
	{
		id: 'reaper-marker-sample-clock',
		file: 'src/common/editor/reaper-import.ts',
		behavior: 'REAPER marker timestamps resolve to nearest interchange sample points while retaining their authored names and ordering.',
		conversions: [{ helper: 'secondsToSampleFrame', policies: ['point'] }],
	},
	{
		id: 'timeline-interchange-midi-source-clock',
		file: 'src/common/editor/timeline-interchange-midi.ts',
		behavior: 'Imported MIDI encloses its synthesized source extent and resolves authored event positions to nearest samples at the project clock with exact integer products.',
		conversions: [{ helper: 'roundRational', policies: ['enclosingEnd', 'point'] }],
	},
	{
		id: 'timeline-interchange-mix-automation-clock',
		file: 'src/common/editor/timeline-interchange-mix.ts',
		behavior: 'Imported mixer automation scales each absolute authored sample position to the nearest project sample before unit conversion and native lane admission.',
		conversions: [{ helper: 'scaleSampleFrame', policies: ['point'] }],
	},
]);

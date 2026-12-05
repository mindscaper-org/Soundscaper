/* SPDX-License-Identifier: AGPL-3.0-only */

import type { FoundationTimeConversionSite } from './foundation-time-conversion-audit.ts';

/** Focused WP-0.1 inventory for integer sample-rate changes of basis. */
export const FOUNDATION_RATE_CONVERSION_AUDIT_SITES: readonly FoundationTimeConversionSite[] = [
	{
		id: 'aaf-import-automation-clock',
		file: 'src/common/editor/aaf-import-automation.ts',
		behavior: 'Imported AAF automation retains rational clip-local offsets until rounding onto the project sample grid.',
		conversions: [{ helper: 'roundRational', policies: ['point'] }],
	},
	{
		id: 'workspace-import-placement-rate',
		file: 'src/common/editor/ui/workspace/import-workspace-routed-files.ts',
		behavior: 'Loose-media placement retains its requested time by scaling to the nearest sample on the newly opened project clock.',
		conversions: [{ helper: 'scaleSampleFrame', policies: ['point'] }],
	},
	{
		id: 'generator-inspector-authored-source-duration',
		file: 'src/common/editor/ui/inspector/GeneratorClipPropertiesBody.tsx',
		behavior: 'Generator duration entry uses the authored source EOF on its sequence grid; both absolute sequence edges round to their nearest project sample before their displayed duration is subtracted.',
		conversions: [{ helper: 'videoFrameToSampleFrame', policies: ['point'] }],
	},
	{
		id: 'duplicate-musical-label-range-authority',
		file: 'src/common/editor/controller/edit/internal/duplicate-selection-command.ts',
		behavior: 'Duplicating a selected label range clips its resolved sample endpoints, then exactly inverts those endpoints through the project tempo map to retain authoritative musical coordinates.',
		conversions: [{ helper: 'sampleFrameToBeat', policies: ['exact'] }],
	},
	{
		id: 'annotation-move-gesture-musical-boundary',
		file: 'src/common/editor/ui/timeline/timeline-annotation-move-preview.ts',
		behavior: 'Annotation move gestures resolve the primary sample delta to one exact beat delta; a musical lower bound rounds inward at its enclosing end before exact inversion, while the shared indexed point projector matches native annotation previews.',
		conversions: [{ helper: 'sampleFrameToBeat', policies: ['exact'] }, { helper: 'beatToSampleFrame', policies: ['enclosingEnd'] }],
	},
	{
		id: 'label-file-decimal-timestamps',
		file: 'src/common/editor/label-time-frame.ts',
		behavior: 'Label file decimal seconds and subtitle millisecond clocks retain their exact decimal tokens until one nearest-point conversion to the project sample grid.',
		conversions: [{ helper: 'roundRational', policies: ['point'] }],
	},
	{
		id: 'dawproject-signature-seconds-position',
		file: 'src/common/editor/dawproject-import-maps.ts',
		behavior: 'Seconds-based signature automation rounds once onto the project sample grid, then converts exactly through the imported tempo map before meter changes are snapped to bars.',
		conversions: [{ helper: 'sampleFrameToBeat', policies: ['exact'] }],
	},
	{
		id: 'edl-camera-timecode-origin',
		file: 'src/common/editor/edl-source-in-point.ts',
		behavior: 'Camera timecode origin and native media trim are added as exact seconds before nearest-point conversion to the EDL sequence frame grid.',
		conversions: [{ helper: 'roundRational', policies: ['point'] }],
	},
	{
		id: 'fcpxml-audio-sequence-extent',
		file: 'src/common/editor/fcpxml-export.ts',
		behavior: 'Audio clip positions and durations retain exact sample times; the enclosing sequence duration rounds outward to cover the final audio sample on its video frame grid.',
		conversions: [{ helper: 'roundRational', policies: ['enclosingEnd'] }],
	},
	{
		id: 'external-video-companion-audio-rebuild',
		file: 'src/common/editor/controller/import/internal/external-media-audio-decoder.ts',
		behavior: 'Reopening a referenced video reconstructs its companion audio at the saved project rate using the same nearest-frame resampling length as the original import, before padding or trimming to the timeline extent.',
		conversions: [{ helper: 'scaleSampleFrame', policies: ['point'] }],
	},
	{
		id: 'video-export-audio-encode-extent',
		file: 'src/common/editor/video-keyframe-mediabunny-execution.ts',
		behavior: 'Movie export rounds the resampled audio endpoint outward on the encoder clock before padding the programme to cover its authored picture extent.',
		conversions: [{ helper: 'scaleSampleFrame', policies: ['enclosingEnd'] }],
	},
	{
		id: 'clip-spreadsheet-source-replacement',
		file: 'src/common/editor/clip-spreadsheet.ts',
		behavior: 'Replacing a spreadsheet clip source rescales its source offset and duration onto the replacement sample grid with point rounding while preserving their seconds and timeline coordinates.',
		conversions: [{ helper: 'scaleSampleFrame', policies: ['point'] }],
	},
	{
		id: 'clip-spreadsheet-time-cells',
		file: 'src/common/editor/clip-spreadsheet-values.ts',
		behavior: 'Spreadsheet time cells use point rounding on their owning sample grid. Source and timeline durations change sample-rate basis exactly at neutral speed; speed changes convert the authored seconds under the same explicit point policy.',
		conversions: [
			{ helper: 'sampleFrameToSeconds', policies: ['exact'] },
			{ helper: 'scaleSampleFrame', policies: ['point'] },
			{ helper: 'secondsToSampleFrame', policies: ['point'] },
		],
	},
	{
		id: 'export-source-working-set-cache-extent',
		file: 'src/common/editor/export-source-working-set.ts',
		behavior: 'Scalar export cache admission encloses the project-rate clip duration on the source sample grid so fractional final frames and large exact extents cannot undercount retained PCM.',
		conversions: [{ helper: 'scaleSampleFrame', policies: ['enclosingEnd'] }],
	},
	{
		id: 'export-output-frame-sizing',
		file: 'src/common/editor/export.js',
		behavior: 'Programme and effect-tail extents are independently scaled into the output rate with enclosing-end rounding so neither requested range can be shortened by conversion.',
		conversions: [{ helper: 'scaleSampleFrame', policies: ['enclosingEnd'] }],
	},
	{
		id: 'aup4-warp-material-native-extent',
		file: 'src/common/editor/aup4-warp-material.ts',
		behavior: 'AUP4 warped material renders the authoritative visible clip in project frames, then converts that exact duration to the fixed native track rate with point rounding before resampling. The delivered source duration replaces the prior unwarped source window.',
		conversions: [{ helper: 'scaleSampleFrame', policies: ['point'] }],
	},
	{
		id: 'aup4-export-resample-length',
		file: 'src/common/editor/aup4-export-variants.js',
		behavior: 'AUP4 export derives the destination PCM extent from the admitted source length and source/output rates under point rounding before the bounded resampler runs.',
		conversions: [{ helper: 'scaleSampleFrame', policies: ['point'] }],
	},
	{
		id: 'project-bin-source-rate-conform',
		file: 'src/common/editor/commands/project-source-bin-runtime.js',
		behavior: 'Project Bin source replacement changes clip source starts and extents from the prior source rate into the replacement source rate under point rounding.',
		conversions: [{ helper: 'scaleSampleFrame', policies: ['point'] }],
	},
	{
		id: 'incremental-wav-import-duration',
		file: 'src/common/editor/controller/import/internal/incremental-wav-import-service.ts',
		behavior: 'Incremental WAV import changes the decoded source length into project-rate timeline frames once under point rounding.',
		conversions: [{ helper: 'scaleSampleFrame', policies: ['point'] }],
	},
	{
		id: 'linked-wav-import-duration',
		file: 'src/common/editor/controller/import/internal/linked-media/linked-wav-import-service.ts',
		behavior: 'Linked WAV import changes the verified descriptor length into project-rate timeline frames once under point rounding.',
		conversions: [{ helper: 'scaleSampleFrame', policies: ['point'] }],
	},
	{
		id: 'decoded-project-import-duration',
		file: 'src/common/editor/controller/import/internal/project-import-service-runtime.ts',
		behavior: 'Decoded audio import changes canonical buffer length into project-rate clip duration once under point rounding.',
		conversions: [{ helper: 'scaleSampleFrame', policies: ['point'] }],
	},
	{
		id: 'source-audio-resample-length',
		file: 'src/common/editor/controller/source/source-audio.ts',
		behavior: 'Source materialization derives the destination buffer length from the source and requested rates under point rounding before resampling.',
		conversions: [{ helper: 'scaleSampleFrame', policies: ['point'] }],
	},
	{
		id: 'track-resample-derived-length',
		file: 'src/common/editor/controller/track-audio/internal/track-transform-service.ts',
		behavior: 'Track resampling uses the same point-rounded source-to-project rate conversion for storage preflight and the actual derived output extent.',
		conversions: [{ helper: 'scaleSampleFrame', policies: ['point'] }],
	},
	{
		id: 'rex-slice-source-clock',
		file: 'src/common/editor/rex/rex-source-clock.ts',
		behavior: 'REX slice markers round to the nearest sample on the rewritten source clock before clamping to the new source extent.',
		conversions: [{ helper: 'scaleSampleFrame', policies: ['point'] }],
	},
	{
		id: 'offline-context-rate-projection',
		file: 'src/common/editor/engine/rendering.ts',
		behavior: 'Offline rendering changes requested and warmup project extents into the actual audio-context rate under point rounding before scheduling capture.',
		conversions: [{ helper: 'scaleSampleFrame', policies: ['point'] }],
	},
	{
		id: 'native-plugin-buffer-rate-admission',
		file: 'src/common/editor/engine/native-plugin-realtime-render.ts',
		behavior: 'Native plug-in buffer admission changes the requested project extent, including effect tail, into the realtime capture rate under point rounding before allocating PCM.',
		conversions: [{ helper: 'scaleSampleFrame', policies: ['point'] }],
	},
	{
		id: 'mastering-sequence-output-rate',
		file: 'src/common/editor/mastering-sequence-delivery.ts',
		behavior: 'Each authored gap, region extent, and fade changes sample-rate basis independently under point rounding before accumulation, preserving the sequence part boundaries.',
		conversions: [{ helper: 'scaleSampleFrame', policies: ['point'] }],
	},
	{
		id: 'riff-cue-delivery-clock',
		file: 'src/common/editor/riff-cue-delivery-clock.ts',
		behavior: 'RIFF delivery encloses the rendered PCM extent at the output rate and maps authored cue positions to the nearest sample from the same origin. A region ending with the delivery uses its exclusive PCM endpoint.',
		conversions: [{ helper: 'scaleSampleFrame', policies: ['enclosingEnd', 'point'] }],
	},
	{
		id: 'mastering-sequence-cart-cue-output-rate',
		file: 'src/common/editor/mastering-sequence-cart.ts',
		behavior: 'Each retained CART cue converts its source-relative project frame to the nearest output-rate frame before adding that occurrence\'s assembled lead-in; cues on an exclusive source end are bounded by the delivered segment end.',
		conversions: [{ helper: 'scaleSampleFrame', policies: ['point'] }],
	},
	{
		id: 'recording-preview-rate-conform',
		file: 'src/common/editor/controller/recording/recording-model.ts',
		behavior: 'Captured frame counts change from the input device rate to the project output rate once under point rounding without unsafe floating multiplication. A timed recording converts its wall-clock duration to an enclosing-end frame offset, so it never stops before the requested instant.',
		conversions: [
			{ helper: 'countInSampleFrames', policies: ['point'] },
			{ helper: 'scaleSampleFrame', policies: ['point'] },
			{ helper: 'secondsToSampleFrame', policies: ['enclosingEnd'] },
		],
	},
	{
		id: 'project-bin-replacement-rate-conform',
		file: 'src/common/editor/controller/import/internal/project-bin/project-bin-runtime.ts',
		behavior: 'Replacement admission maps source starts and extents from the prior media rate into the candidate rate under point rounding before checking for shortened clips.',
		conversions: [{ helper: 'scaleSampleFrame', policies: ['point'] }],
	},
];

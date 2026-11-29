/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AudioClipLeaf, AudioSourceLeaf } from '../common/editor/project-media-types.ts';
import { resolveRuntimeClipProjection } from '../common/editor/runtime-clip-projection.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';

/** A single clock for the notes, chased controllers and clip processors. */
export function legacyMidiClipTiming(project: SoundscaperProject, clip: AudioClipLeaf & Readonly<Record<string, unknown>>,
	source: AudioSourceLeaf, playbackRate: number) {
	const { timelineStartFrame, durationFrames } = resolveRuntimeClipProjection(project, clip);
	const projectRate = project.sampleRate * playbackRate;
	const start = timelineStartFrame / projectRate;
	const duration = durationFrames / projectRate;
	if (playbackRate !== 1 && start + duration > 48 * 3600) {
		throw new UnsupportedTracktionProjection('Tracktion cannot represent a playback timeline longer than 48 hours.');
	}
	const independent = !clip.linkPitchAndTempo && (clip.pitchCents !== 0 || clip.speedRatio !== 1
		|| (clip.anchor === 'musical' && clip.musicalExtent === 'beat'));
	const rate = (clip.sourceDurationFrames * project.sampleRate) / (durationFrames * source.sampleRate);
	if (independent && clip.preserveFormants && (clip.pitchCents !== 0 || rate !== 1)) {
		throw new UnsupportedTracktionProjection('Tracktion cannot represent this MIDI clip’s formant-preserving transform.');
	}
	const framesPerSecond = source.sampleRate * rate * playbackRate;
	const oscillatorRate = independent ? playbackRate : rate * playbackRate;
	const transpose = (independent ? clip.pitchCents / 100 : 0) + 12 * Math.log2(oscillatorRate);
	return { start, duration, durationFrames, projectRate, framesPerSecond, oscillatorRate, transpose,
		offset: clip.sourceStartFrame / framesPerSecond };
}

export type LegacyMidiClipTiming = ReturnType<typeof legacyMidiClipTiming>;

/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AudioWarpRuntimeProject } from '../common/editor/audio-warp-runtime.ts';
import type { AudioClipLeaf, AudioSourceLeaf } from '../common/editor/project-media-types.ts';
import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';
import { legacyTracktionLinearRate, legacyTracktionWarp } from './tracktion-legacy-warp.ts';

type ResolvedClip = AudioClipLeaf & Readonly<{ durationFrames: number; timelineStartFrame: number }>;

export function legacyTracktionClipTime(project: AudioWarpRuntimeProject, clip: ResolvedClip,
	source: AudioSourceLeaf, playbackRate: number) {
	if (clip.stretchToTempo) throw unsupported('automatic clip tempo matching');
	const duration = clip.durationFrames / project.sampleRate;
	const offsetFrames = clip.reversed ? source.frameCount - clip.sourceStartFrame - clip.sourceDurationFrames : clip.sourceStartFrame;
	if (clip.warpMap) {
		return rateMap(legacyTracktionWarp(project, clip, source.sampleRate, playbackRate));
	}
	const geometryChangesRate = clip.durationFrames * source.sampleRate !== clip.sourceDurationFrames * project.sampleRate;
	const pitch = clip.linkPitchAndTempo ? 0 : clip.pitchCents / 100;
	// The stock proxy stretches at the source clock. Pitching up can need
	// bandwidth above that clock's Nyquist limit.
	if (pitch > 0 && source.sampleRate < project.sampleRate) throw unsupported('upward clip pitch at a higher working clock');
	const preservePitchOnRetime = !clip.linkPitchAndTempo && geometryChangesRate
		&& (clip.speedRatio !== 1 || (clip.anchor === 'musical' && clip.musicalExtent === 'beat'));
	const position = offsetFrames / source.sampleRate;
	if (preservePitchOnRetime) {
		const speed = clip.sourceDurationFrames / source.sampleRate / duration;
		// Tracktion's stock clip stretch ratio range.
		if (speed < .01 || speed > 20 || playbackRate !== 1
			|| (pitch !== 0 && clip.preserveFormants)) throw unsupported('this independent clip stretch');
		return { offset: position / speed, speed, pitch, stretchMode: 15, warp: undefined };
	}
	if (pitch !== 0 && (geometryChangesRate || playbackRate !== 1 || clip.preserveFormants)) throw unsupported('this independent clip pitch');
	if (geometryChangesRate) return rateMap(legacyTracktionLinearRate(duration / playbackRate, offsetFrames, offsetFrames + clip.sourceDurationFrames));
	return { offset: position / playbackRate, speed: playbackRate, pitch, stretchMode: 0, warp: undefined };
}

function rateMap(warp: string) {
	return { offset: 0, speed: 1, pitch: 0, stretchMode: 0, warp };
}

function unsupported(feature: string): UnsupportedTracktionProjection {
	return new UnsupportedTracktionProjection(`Tracktion cannot represent ${feature}.`);
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import { clipCanLoop, readClipLoop } from '../common/editor/audio-clip-loop.ts';
import type { AudioWarpRuntimeProject } from '../common/editor/audio-warp-runtime.ts';
import type { AudioClipLeaf, AudioSourceLeaf } from '../common/editor/project-media-types.ts';
import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';
import { legacyTracktionLinearRate, legacyTracktionWarp } from './tracktion-legacy-warp.ts';

type ResolvedClip = AudioClipLeaf & Readonly<{ durationFrames: number; timelineStartFrame: number }>;
type TracktionClipTime = Readonly<{
	offset: number; speed: number; pitch: number; stretchMode: number; warp?: string;
	stretchPlaybackRate?: number; stretchSampleRate?: number;
	loop?: Readonly<{ loopStart: number; loopLength: number; soundscaperLoopProxyRate?: number }>;
}>;

export function legacyTracktionClipTime(project: AudioWarpRuntimeProject, clip: ResolvedClip,
	source: AudioSourceLeaf, playbackRate: number): TracktionClipTime {
	if (clip.stretchToTempo) throw unsupported('automatic clip tempo matching');
	const loop = readClipLoop(clip);
	if (loop && !clipCanLoop(clip)) throw unsupported('this clip loop geometry');
	const sourceCycleFrames = loop?.periodFrames ?? clip.durationFrames;
	const duration = sourceCycleFrames / project.sampleRate;
	const offsetFrames = clip.reversed ? source.frameCount - clip.sourceStartFrame - clip.sourceDurationFrames : clip.sourceStartFrame;
	if (clip.warpMap) {
		return rateMap(legacyTracktionWarp(project, clip, source.sampleRate, playbackRate));
	}
	const geometryChangesRate = sourceCycleFrames * source.sampleRate !== clip.sourceDurationFrames * project.sampleRate;
	const pitch = clip.linkPitchAndTempo ? 0 : clip.pitchCents / 100;
	const workingRate = Math.min(project.sampleRate, 192_000);
	const workingClock = pitch > 0 && source.sampleRate < workingRate ? { stretchSampleRate: workingRate } : {};
	const preservePitchOnRetime = !clip.linkPitchAndTempo && geometryChangesRate
		&& (clip.speedRatio !== 1 || (clip.anchor === 'musical' && clip.musicalExtent === 'beat'));
	const position = offsetFrames / source.sampleRate;
	if (loop) {
		const stretch = pitch !== 0 || preservePitchOnRetime;
		const sourceRate = clip.sourceDurationFrames / source.sampleRate / duration;
		if (stretch && (sourceRate < .01 || sourceRate > 20 || duration * (workingClock.stretchSampleRate ?? source.sampleRate) < 1)) {
			throw unsupported('this independent clip loop stretch');
		}
		const playedRate = sourceRate * playbackRate;
		// Tracktion adds the source loop origin when wrapping the clip-relative offset.
		return { offset: loop.offsetFrames / project.sampleRate / playbackRate,
			speed: stretch ? sourceRate : playedRate, pitch, stretchMode: stretch ? 15 : 0, ...workingClock,
			loop: { loopStart: position / playedRate, loopLength: duration / playbackRate,
				...(stretch && { soundscaperLoopProxyRate: playbackRate }) } };
	}
	if (pitch !== 0 || preservePitchOnRetime) {
		const roundedSourceFrames = Math.round(clip.sourceDurationFrames * project.sampleRate / source.sampleRate);
		if (geometryChangesRate && !preservePitchOnRetime
			&& (workingClock.stretchSampleRate === undefined || sourceCycleFrames !== roundedSourceFrames)) {
			throw unsupported('this independent clip pitch');
		}
		const speed = preservePitchOnRetime ? clip.sourceDurationFrames / source.sampleRate / duration : 1;
		// Tracktion's stock clip stretch ratio range.
		if (speed < .01 || speed > 20) throw unsupported('this independent clip stretch');
		return { offset: position / speed / playbackRate, speed, pitch, stretchMode: 15, ...workingClock,
			...(playbackRate !== 1 && { stretchPlaybackRate: playbackRate }) };
	}
	if (geometryChangesRate) return rateMap(legacyTracktionLinearRate(duration / playbackRate, offsetFrames, offsetFrames + clip.sourceDurationFrames));
	return { offset: position / playbackRate, speed: playbackRate, pitch, stretchMode: 0 };
}

function rateMap(warp: string) {
	return { offset: 0, speed: 1, pitch: 0, stretchMode: 0, warp };
}

function unsupported(feature: string): UnsupportedTracktionProjection {
	return new UnsupportedTracktionProjection(`Tracktion cannot represent ${feature}.`);
}

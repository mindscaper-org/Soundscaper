/* SPDX-License-Identifier: AGPL-3.0-only */

import { readClipLoop } from './audio-clip-loop.ts';
import { normalizeAudioWarpRuntimeInputs, isMusicalAudioWarpClip, type AudioWarpAuthorityRuntimeClip } from './audio-warp-runtime-authority.ts';
import { MIDI_FILE_MAX_EVENTS } from './midi-file-types.ts';
import { resolveRuntimeClipProjection, type RuntimePersistedClip, type RuntimeClipProjection } from './runtime-clip-projection.ts';
import { addRationals, beatToSampleFrame, compareRationals, createBreakpointMapEvaluator, roundRational, type HoldTempoMap } from './timeline-time.ts';

interface ProjectionProject extends Readonly<Record<string, unknown>> { readonly sampleRate: number; readonly tempoMap: HoldTempoMap }
export interface MidiClipOccurrence {
	readonly start: number;
	readonly sourceFrames: number;
	readonly timelineStart: number;
	readonly timelineEnd: number;
	readonly initializePerformance?: boolean;
	global(frame: number): number;
}

interface OccurrenceWindow { readonly fromFrame: number; readonly toFrame: number }

/** Use playback's warp authority and optionally visit only repeats in a timeline window. */
export function* midiClipOccurrences(project: ProjectionProject, persistedClip: RuntimePersistedClip,
	window?: OccurrenceWindow): Generator<MidiClipOccurrence> {
	const clip = resolveRuntimeClipProjection(project, persistedClip);
	const start = clip.sourceStartFrame;
	const sourceFrames = clip.sourceDurationFrames;
	const loop = readClipLoop(clip);
	const overlaps = !window || (window.fromFrame < window.toFrame
		&& clip.timelineEndFrame > window.fromFrame && clip.timelineStartFrame < window.toFrame);
	if (!loop) {
		if (overlaps) yield { start, sourceFrames, timelineStart: clip.timelineStartFrame, timelineEnd: clip.timelineEndFrame, global: sourceProjector(project, clip, clip.timelineStartFrame, clip.durationFrames) };
		return;
	}
	const { offsetFrames, periodFrames } = loop;
	const count = Math.ceil((offsetFrames + clip.durationFrames) / periodFrames);
	if (count > MIDI_FILE_MAX_EVENTS) throw new RangeError('MIDI export contains too many loop repetitions.');
	if (!overlaps) return;
	const firstOrigin = clip.timelineStartFrame - offsetFrames;
	let firstIndex = 0;
	if (window && window.fromFrame >= firstOrigin + periodFrames) {
		let upper = count;
		while (firstIndex < upper) {
			const middle = Math.floor((firstIndex + upper) / 2);
			const end = firstOrigin + middle * periodFrames + periodFrames;
			if (end <= window.fromFrame) firstIndex = middle + 1;
			else upper = middle;
		}
	}
	for (let index = firstIndex; index < count; index += 1) {
		const origin = firstOrigin + index * periodFrames;
		const timelineStart = Math.max(clip.timelineStartFrame, origin);
		if (window && timelineStart >= window.toFrame) break;
		const timelineEnd = Math.min(clip.timelineEndFrame, origin + periodFrames);
		const source = (timeline: number): number => {
			const offset = timeline - origin;
			return start + sourcePosition(clip.reversed === true ? periodFrames - offset : offset, sourceFrames, periodFrames);
		};
		const from = source(timelineStart);
		const to = source(timelineEnd);
		yield { start: Math.min(from, to), sourceFrames: Math.abs(to - from), timelineStart, timelineEnd, initializePerformance: true,
			global: sourceProjector(project, clip, origin, periodFrames) };
	}
}

/** Keep exact integer boundaries exact, and retain fractional source windows. */
function sourcePosition(offset: number, frames: number, period: number): number {
	const numerator = offset * frames;
	if (Number.isSafeInteger(numerator)) return numerator / period;
	const exact = BigInt(offset) * BigInt(frames), denominator = BigInt(period);
	return Number(exact / denominator) + Number(exact % denominator) / period;
}

function sourceProjector(project: ProjectionProject, clip: RuntimeClipProjection, origin: number, period: number): (frame: number) => number {
	if (clip.warpMap != null) {
		const { clip: authority, map } = normalizeAudioWarpRuntimeInputs(project, clip as AudioWarpAuthorityRuntimeClip);
		const points = map.points.map(point => ({ ...point, outer: point.source, source: point.outer }));
		const segments = points.slice(1).map((point, index) => createBreakpointMapEvaluator({ ...map, points: [points[index]!, point] }));
		const musical = isMusicalAudioWarpClip(authority);
		return frame => {
			let low = 0, high = points.length - 1;
			while (low + 1 < high) {
				const middle = Math.floor((low + high) / 2);
				if (compareRationals(frame, points[middle]!.outer) >= 0) low = middle;
				else high = middle;
			}
			const outer = segments[low]!(frame);
			return musical ? beatToSampleFrame(addRationals(authority.musicalStartBeat!, outer), project.tempoMap, project.sampleRate, 'point')
				: clip.timelineStartFrame + roundRational(outer.num, outer.den, 'point');
		};
	}
	return frame => Math.round(origin + (clip.reversed === true ? clip.sourceEndFrame - frame : frame - clip.sourceStartFrame) * period / clip.sourceDurationFrames);
}

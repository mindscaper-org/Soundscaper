/* SPDX-License-Identifier: AGPL-3.0-only */

import { clipEnvelopeEvaluator } from './clip-envelope-preparation.ts';
import { evaluateClipEdgeGainAt } from '../audio-clip-transition-gain.ts';
import type { FrameRange } from '../audio-clip-overlap.ts';
import { linearRamp, setParam } from './audio-node-utils.ts';
import {
	clampFrame,
	finite,
	getProjectDurationFrames,
} from './buffer-math.ts';
import type { ProjectGainParams, ScheduledGainParam } from './project-graph.ts';
import { compileProjectGainEvents } from './project-gain-event-plan.ts';
import type {
	EngineClip,
	EngineGainOwner,
	EngineProject,
} from './types.ts';

export interface ScheduleProjectGainsOptions {
	readonly context: BaseAudioContext;
	readonly project: EngineProject;
	readonly gainParams: Partial<ProjectGainParams>;
	readonly fromFrame: number;
	readonly toFrame: number;
	readonly contextStartTime: number;
	readonly sampleRate: number;
	readonly transportRate: number;
}

export function scheduleProjectGains({
	context,
	project,
	gainParams,
	fromFrame,
	toFrame,
	contextStartTime,
	sampleRate,
	transportRate,
}: ScheduleProjectGainsOptions): void {
	const durationFrames = Math.max(1, getProjectDurationFrames(project), toFrame);
	const scheduleEnvelope = (owner: EngineGainOwner | undefined, scheduled?: ScheduledGainParam): void => {
		if (!scheduled?.param || !Array.isArray(owner?.envelope) || !owner.envelope.length) return;
		const events = compileProjectGainEvents(owner, {
			fromFrame, toFrame, durationFrames, contextStartTime, sampleRate,
			contextSampleRate: context.sampleRate,
			transportRate,
			latencyFrames: scheduled.latencyFrames,
		});
		for (const event of events) {
			if (event.kind === 'set') setParam(scheduled.param, event.value, event.time);
			else linearRamp(scheduled.param, event.value, event.time);
		}
	};
	const audioTracks = (project.tracks || [])
		.filter((track) => track.type !== 'label' && track.type !== 'video');
	for (const [trackIndex, track] of audioTracks.entries()) {
		scheduleEnvelope(track, gainParams.tracks?.get(String(track.id ?? trackIndex)));
	}
	for (const [index, bus] of (project.mixer?.groups || []).entries()) {
		scheduleEnvelope(bus, gainParams.groups?.get(String(bus.id ?? index)));
	}
	for (const [index, bus] of (project.mixer?.sends || []).entries()) {
		scheduleEnvelope(bus, gainParams.sends?.get(String(bus.id ?? index)));
	}
	scheduleEnvelope(project.master, gainParams.master || undefined);
}

export interface ClipGainOptions {
	readonly crossfadeInRanges?: readonly FrameRange[];
	readonly crossfadeOutRanges?: readonly FrameRange[];
}

type FadeRamp = readonly [frame: number, value: number];
interface FadeCurve {
	readonly duration: number;
	readonly fadeFrames: number;
	readonly shape: number | undefined;
	readonly ranges: readonly FrameRange[];
	readonly boundaries: readonly number[];
	readonly evaluate: (frame: number) => number;
	window?: Readonly<{ start: number; end: number; initial: number; ramps: readonly FadeRamp[] }>;
}
const clipFades = new WeakMap<EngineClip, { in?: FadeCurve; out?: FadeCurve }>();
const MAXIMUM_CACHED_FADE_RAMPS = 512;

export function scheduleClipGain(
	fadeInParam: AudioParam,
	fadeOutParam: AudioParam,
	clipGainParam: AudioParam,
	clip: EngineClip,
	segmentStart: number,
	segmentEnd: number,
	duration: number,
	startTime: number,
	sampleRate: number,
	options: ClipGainOptions = {},
): void {
	const magnitude = Math.max(0, finite(clip.gain, 1));
	// Polarity inversion rides on the clip gain: the envelope, fades and
	// crossfades stay positive multipliers on separate nodes, so flipping the
	// sign here inverts the clip without disturbing any of them.
	const baseGain = clip.inverted ? -magnitude : magnitude;
	const envelope = Array.isArray(clip.envelope) ? clip.envelope : [];
	const envelopeAt = clipEnvelopeEvaluator(options, clip, duration);
	setParam(clipGainParam, baseGain * envelopeAt(segmentStart), startTime);
	if (envelope.length) {
		for (const point of envelope) {
			if (point.frame <= segmentStart || point.frame >= segmentEnd) continue;
			linearRamp(
				clipGainParam,
				baseGain * Math.max(0, finite(point.value, 1)),
				startTime + (point.frame - segmentStart) / sampleRate,
			);
		}
		if (segmentEnd > segmentStart) {
			linearRamp(
				clipGainParam,
				baseGain * envelopeAt(segmentEnd),
				startTime + (segmentEnd - segmentStart) / sampleRate,
			);
		}
	}
	scheduleGainAutomation(fadeInParam, fadeCurve(clip, duration, 'in', options.crossfadeInRanges ?? []),
		segmentStart, segmentEnd, startTime, sampleRate);
	scheduleGainAutomation(fadeOutParam, fadeCurve(clip, duration, 'out', options.crossfadeOutRanges ?? []),
		segmentStart, segmentEnd, startTime, sampleRate);
}

export { evaluateClipCrossfadeAt as crossfadeGainAt } from '../audio-clip-transition-gain.ts';

function fadeCurve(clip: EngineClip, duration: number, direction: 'in' | 'out', ranges: readonly FrameRange[]): FadeCurve {
	let entry = clipFades.get(clip);
	if (!entry) { entry = {}; clipFades.set(clip, entry); }
	const incoming = direction === 'in';
	const fadeFrames = clampFrame(incoming ? clip.fadeInFrames : clip.fadeOutFrames, 0, duration);
	const shape = incoming ? clip.fadeInShape : clip.fadeOutShape;
	const cached = entry[direction];
	if (cached?.duration === duration && cached.fadeFrames === fadeFrames && Object.is(cached.shape, shape)
		&& cached.ranges.length === ranges.length && cached.ranges.every(([start, end], index) => {
			const range = ranges[index];
			return range?.[0] === start && range[1] === end;
		})) return cached;
	const owned = ranges.map(([start, end]): FrameRange => [start, end]);
	// An early crossfade-out returns to unity one frame after its last sample.
	const points = incoming ? [0, fadeFrames, ...owned.flat()]
		: [duration - fadeFrames, duration, ...owned.flatMap(([start, end]) => [start, end, end + 1])];
	const curve = { duration, fadeFrames, shape, ranges: owned,
		boundaries: [...new Set(points.filter(Number.isFinite))].sort((left, right) => left - right),
		evaluate: (frame: number) => evaluateClipEdgeGainAt(frame, duration, fadeFrames, owned, direction, shape) };
	if (points.length <= MAXIMUM_CACHED_FADE_RAMPS) entry[direction] = curve;
	else delete entry[direction];
	return curve;
}

function scheduleGainAutomation(
	param: AudioParam,
	curve: FadeCurve,
	segmentStart: number,
	segmentEnd: number,
	startTime: number,
	sampleRate: number,
): void {
	let window = curve.window;
	if (!window || window.start !== segmentStart || window.end !== segmentEnd) {
		const boundaries = curve.boundaries.filter(frame => frame > segmentStart && frame < segmentEnd);
		const points: number[] = [];
		let previous = segmentStart;
		for (const boundary of [...boundaries, segmentEnd]) {
			// Preserve the same adaptive samples for each clipped window.
			addCurvedGainPoints(curve.evaluate, previous, boundary, points, 0);
			previous = boundary;
		}
		window = { start: segmentStart, end: segmentEnd, initial: curve.evaluate(segmentStart),
			ramps: points.map((frame): FadeRamp => [frame, curve.evaluate(frame)]) };
		if (window.ramps.length <= MAXIMUM_CACHED_FADE_RAMPS) curve.window = window;
	}
	setParam(param, window.initial, startTime);
	for (const [frame, value] of window.ramps) {
		linearRamp(param, value, startTime + (frame - segmentStart) / sampleRate);
	}
}

function addCurvedGainPoints(
	evaluate: (frame: number) => number,
	start: number,
	end: number,
	points: number[],
	depth: number,
): void {
	if (end <= start) return;
	const midpoint = (start + end) / 2;
	const first = evaluate(start);
	const last = evaluate(end);
	// Symmetric S-curves meet the endpoint chord at its midpoint. Probe both
	// sides too, so their quarter points cannot be mistaken for a linear fade.
	const curved = [0.25, 0.5, 0.75].some(progress => Math.abs(
		evaluate(start + (end - start) * progress) - (first + (last - first) * progress),
	) > 0.001);
	if (end - start > 1 && depth < 52 && points.length < 512 && curved) {
		addCurvedGainPoints(evaluate, start, midpoint, points, depth + 1);
		addCurvedGainPoints(evaluate, midpoint, end, points, depth + 1);
		return;
	}
	// A sub-frame interval can still straddle an actual audio sample. Schedule
	// that integer frame exactly, especially where shallow shapes rise sharply.
	if (end - start <= 1) {
		const sample = Math.ceil(start);
		if (sample > start && sample < end) points.push(sample);
	}
	points.push(end);
}

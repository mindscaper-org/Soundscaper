/* SPDX-License-Identifier: AGPL-3.0-only */

import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';

import type { AutomationLaneV21 } from '../common/editor/automation-lane-v21.ts';
import { stripParameterDescriptor } from '../common/editor/effect-parameter-descriptors.ts';
import { compileAutomationLaneEventsV21 } from '../common/editor/engine/automation-lane-scheduler-v21.ts';
import type { MixerEndpointV21 } from '../common/editor/mixer-graph-v21.ts';
import { mixerEndpointKeyV21 } from '../common/editor/mixer-signal-edge-v21.ts';
import type { RationalInput } from '../common/editor/timeline-time.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { element } from './tracktion-legacy-edit-xml.ts';

type StripLane = Readonly<{ lane: AutomationLaneV21; gain: boolean }>;
type CurvePoint = Readonly<{ frame: number; value: number; linear: boolean }>;

export function buildLegacyTracktionAutomation(project: SoundscaperProject, beatFrame: (beat: RationalInput) => number,
	playbackRate: number): (source: MixerEndpointV21) => string | undefined {
	const strips = new Map<string, StripLane[]>();
	const tracks = new Set(project.tracks.filter(({ type }) => type === 'audio').map(({ id }) => id));
	const buses = new Set([...project.mixer.groups, ...project.mixer.sends].map(({ id }) => id));
	for (const lane of project.automationLanes) {
		const { address } = lane;
		if (address.kind !== 'strip' || (address.parameterId !== 'gain' && address.parameterId !== 'pan')) throw unsupported('target');
		if (address.strip.kind !== 'master' && !(address.strip.kind === 'track' ? tracks : buses).has(address.strip.id)) throw unsupported('target');
		const key = mixerEndpointKeyV21(address.strip);
		const entry = { lane, gain: address.parameterId === 'gain' };
		const previous = strips.get(key);
		if (previous) previous.push(entry);
		else strips.set(key, [entry]);
	}
	const curves = new Map<string, string>();
	for (const [key, lanes] of strips) {
		const master = key === mixerEndpointKeyV21({ kind: 'master' });
		const native = lanes.map(({ lane, gain }) => stockPoints(lane, gain, project, beatFrame));
		const extended = native.some(points => points === null);
		curves.set(key, lanes.map(({ lane, gain }, index) => {
			const points = extended ? compiledPoints(lane, project, beatFrame) : native[index]!;
			return writeCurve(points, gain, master, extended, project.sampleRate * playbackRate);
		}).join('\n'));
	}
	return (source) => curves.get(mixerEndpointKeyV21(source));
}

function stockPoints(lane: AutomationLaneV21, gain: boolean, project: SoundscaperProject,
	beatFrame: (beat: RationalInput) => number): CurvePoint[] | null {
	if (!lane.segments.every(({ kind }) => kind === 'hold' || (!gain && kind === 'linear'))
		|| (gain && lane.points.some(({ value }) => value !== 0 && (value < .00001 || value > 10 ** .3)))) return null;
	if (lane.timebase === 'absolute-samples') {
		return lane.points.map(({ position, value }, index) => ({ frame: Number(position), value, linear: lane.segments[index]?.kind !== 'hold' }));
	}
	const points = compiledPoints(lane, project, beatFrame);
	return points.some(({ frame }, index) => index > 0 && frame === points[index - 1]!.frame) ? null : points;
}

function compiledPoints(lane: AutomationLaneV21, { tempoMap, sampleRate }: SoundscaperProject,
	beatFrame: (beat: RationalInput) => number): CurvePoint[] {
	try {
		const last = lane.points.at(-1)!.position;
		const end = typeof last === 'number' ? last : beatFrame(last);
		// The compatibility scheduler already bounds smooth interpolation error
		// and inserts tempo boundaries before projecting beats to the audio clock.
		const events = compileAutomationLaneEventsV21(lane, {
			fromFrame: 0, toFrame: Math.max(1, end), sampleRate, tempoMap, descriptor: stripParameterDescriptor(lane.address),
		});
		return events.map(({ frame, value }, index) => ({ frame, value, linear: events[index + 1]?.kind === 'linear' }));
	} catch (error) {
		if (error instanceof RangeError) throw unsupported('event count or positions');
		throw error;
	}
}

function writeCurve(points: readonly CurvePoint[], gain: boolean, master: boolean, extended: boolean, framesPerSecond: number): string {
	const xml = points.map(({ frame, value, linear }) => {
		const time = frame / framesPerSecond;
		if (!Number.isFinite(time) || time < 0 || time > 48 * 3600) throw unsupported('position');
		return extended ? element('POINT', { time, value, linear })
			: element('POINT', { t: time, v: gain ? legacyFaderPosition(value) : value, c: linear ? 0 : 1 });
	}).join('\n');
	if (extended) return element(gain ? 'SOUNDSCAPERGAIN' : 'SOUNDSCAPERPAN', {}, xml);
	return element('AUTOMATIONCURVE', { paramID: `${master ? 'master ' : ''}${gain ? 'volume' : 'pan'}` }, xml);
}

// Tracktion VolumeAndPan stores the fader position rather than linear gain.
export function legacyFaderPosition(gain: number): number {
	return gain === 0 ? 0 : Math.exp((20 * Math.log10(gain) - 6) / 20);
}

function unsupported(detail: string): Error {
	return new UnsupportedTracktionProjection(`This Soundscaper project uses automation ${detail} that Tracktion project conversion does not support yet.`);
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';

import type { AutomationLaneV21 } from '../common/editor/automation-lane-v21.ts';
import { effectParameterInventory, stripParameterDescriptor } from '../common/editor/effect-parameter-descriptors.ts';
import { compileAutomationLaneEventsV21 } from '../common/editor/engine/automation-lane-scheduler-v21.ts';
import type { MixerEndpointV21, MixerStripV21 } from '../common/editor/mixer-graph-v21.ts';
import { mixerEndpointKeyV21 } from '../common/editor/mixer-signal-edge-v21.ts';
import type { ParameterAddress } from '../common/editor/parameter-address.ts';
import type { RationalInput } from '../common/editor/timeline-time.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { element } from './tracktion-legacy-edit-xml.ts';
import { isTracktionFilterControl, isTracktionResonantFilter } from './tracktion-filter-contract.ts';
import { isTracktionCompressorControl, tracktionCompressorCurveTags } from './tracktion-rack-settings-contract.ts';

type StripParameter = Extract<AutomationLaneV21['address'], { kind: 'strip' }>['parameterId'];
type StripLane = Readonly<{ lane: AutomationLaneV21; parameter: StripParameter }>;
type CurvePoint = Readonly<{ frame: number; value: number; linear: boolean }>;

export function buildLegacyTracktionAutomation(project: SoundscaperProject, beatFrame: (beat: RationalInput) => number,
	playbackRate: number) {
	const strips = new Map<string, StripLane[]>();
	const edges = new Map<string, string>();
	const effects = new Map<string, string>();
	const edgeIds = new Set(project.mixer.edges.map(({ id }) => id));
	const framesPerSecond = project.sampleRate * playbackRate;
	const tracks = new Set(project.tracks.filter(({ type }) => type === 'audio').map(({ id }) => id));
	const buses = new Map([...project.mixer.groups, ...project.mixer.sends, ...project.mixer.cues].map(bus => [bus.id, bus]));
	for (const lane of project.automationLanes) {
		const { address } = lane;
		if (address.kind === 'edge' && edgeIds.has(address.edgeId)) {
			edges.set(address.edgeId, envelope(compiledPoints(lane, project, beatFrame), 'SOUNDSCAPERGAIN', framesPerSecond));
			continue;
		}
		if (address.kind === 'effect') {
			const projection = effectAutomation(project, address, buses);
			if (!projection) throw unsupported('target');
			const { tag, descriptor } = projection;
			const key = effectKey(address.strip, address.effectId);
			effects.set(key, (effects.get(key) ?? '') + envelope(compiledPoints(lane, project, beatFrame, descriptor), tag, framesPerSecond));
			continue;
		}
		if (address.kind !== 'strip') throw unsupported('target');
		if (address.strip.kind !== 'master' && !(address.strip.kind === 'track' ? tracks : buses).has(address.strip.id)) throw unsupported('target');
		const key = mixerEndpointKeyV21(address.strip);
		const entry = { lane, parameter: address.parameterId };
		const previous = strips.get(key);
		if (previous) previous.push(entry);
		else strips.set(key, [entry]);
	}
	function strip(source: MixerEndpointV21, deviceMaster = false) {
		const lanes = strips.get(mixerEndpointKeyV21(source));
		if (!lanes) return undefined;
		const native = lanes.map(({ lane, parameter }) => parameter === 'mute' ? null : stockPoints(lane, parameter === 'gain', project, beatFrame));
		// A mono boundary folds both panner channels. Keep the resulting level
		// on the authored sample clock even during a continuous pan.
		const extended = project.masterChannels === 1 || native.some(points => points === null);
		const xml = lanes.map(({ lane, parameter }, index) => extended
			? envelope(compiledPoints(lane, project, beatFrame), parameter === 'mute' ? 'SOUNDSCAPERMUTE'
				: parameter === 'gain' ? 'SOUNDSCAPERGAIN' : 'SOUNDSCAPERPAN', framesPerSecond)
			: stockCurve(native[index]!, parameter === 'gain', deviceMaster, framesPerSecond)).join('\n');
		return { xml, mute: lanes.some(({ parameter }) => parameter === 'mute') };
	}
	return { strip, edges,
		effect: (source: MixerEndpointV21, effectId: string) => effects.get(effectKey(source, effectId)) };
}

function effectKey(source: MixerEndpointV21, effectId: string): string {
	return JSON.stringify([mixerEndpointKeyV21(source), effectId]);
}

function effectAutomation(project: SoundscaperProject, { strip, effectId, elementId, parameterId }: Extract<ParameterAddress, { kind: 'effect' }>,
	buses: ReadonlyMap<string, MixerStripV21>) {
	if (elementId !== undefined) return undefined;
	const track = strip.kind === 'track' ? project.tracks.find(({ id }) => id === strip.id) : undefined;
	const owner = strip.kind === 'master' ? project.master : strip.kind === 'mixer-node' ? buses.get(strip.id) : track?.type === 'audio' ? track : undefined;
	const effect = owner?.effects.find(({ id }) => id === effectId);
	if (!effect) return undefined;
	const tag = effect.type === 'compressor' && isTracktionCompressorControl(parameterId) ? tracktionCompressorCurveTags[parameterId]
		: isTracktionResonantFilter(effect.type) && isTracktionFilterControl(parameterId)
			? (parameterId === 'q' ? 'SOUNDSCAPERQUALITY' : 'SOUNDSCAPERFREQUENCY') : undefined;
	if (!tag) return undefined;
	const descriptor = effectParameterInventory(strip, effect, { sampleRate: project.sampleRate }).descriptors.find(({ address, automatable }) =>
		automatable && address.kind === 'effect' && address.parameterId === parameterId);
	return descriptor && { tag, descriptor };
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
	beatFrame: (beat: RationalInput) => number, descriptor = stripParameterDescriptor(lane.address)): CurvePoint[] {
	try {
		const last = lane.points.at(-1)!.position;
		const end = typeof last === 'number' ? last : beatFrame(last);
		// The compatibility scheduler already bounds smooth interpolation error
		// and inserts tempo boundaries before projecting beats to the audio clock.
		const events = compileAutomationLaneEventsV21(lane, {
			fromFrame: 0, toFrame: Math.max(1, end), sampleRate, tempoMap, descriptor,
		});
		return events.map(({ frame, value }, index) => ({ frame, value, linear: events[index + 1]?.kind === 'linear' }));
	} catch (error) {
		if (error instanceof RangeError) throw unsupported('event count or positions');
		throw error;
	}
}

function stockCurve(points: readonly CurvePoint[], gain: boolean, master: boolean, framesPerSecond: number): string {
	const xml = points.map(({ frame, value, linear }) => element('POINT', {
		t: seconds(frame, framesPerSecond), v: gain ? legacyFaderPosition(value) : value, c: linear ? 0 : 1,
	})).join('\n');
	return element('AUTOMATIONCURVE', { paramID: `${master ? 'master ' : ''}${gain ? 'volume' : 'pan'}` }, xml);
}

function envelope(points: readonly CurvePoint[], type: string, framesPerSecond: number): string {
	return element(type, {}, points.map(({ frame, value, linear }) => element('POINT', {
		time: seconds(frame, framesPerSecond), value, linear,
	})).join('\n'));
}

export function tracktionConstantGain(value: number): string {
	return envelope([{ frame: 0, value, linear: false }], 'SOUNDSCAPERGAIN', 1);
}

export const tracktionClosedMute = envelope([{ frame: 0, value: 1, linear: false }], 'SOUNDSCAPERMUTE', 1);

function seconds(frame: number, framesPerSecond: number): number {
	const time = frame / framesPerSecond;
	if (!Number.isFinite(time) || time < 0 || time > 48 * 3600) throw unsupported('position');
	return time;
}

// Tracktion VolumeAndPan stores the fader position rather than linear gain.
export function legacyFaderPosition(gain: number): number {
	return gain === 0 ? 0 : Math.exp((20 * Math.log10(gain) - 6) / 20);
}

function unsupported(detail: string): Error {
	return new UnsupportedTracktionProjection(`This Soundscaper project uses automation ${detail} that Tracktion project conversion does not support yet.`);
}

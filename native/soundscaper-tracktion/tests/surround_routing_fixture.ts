/* SPDX-License-Identifier: AGPL-3.0-only */

import type { MixerEdgeV21, MixerStripV21 } from '../../../src/common/editor/mixer-graph-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../../../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';

export const surroundRouteStep = 48_013;
export const implicitSurroundRoutes = ['stereo Master', 'direct stereo Main', 'quad into 5.1', 'direct mono Main', 'direct quad Main'] as const;

export function tracktionSurroundProject(channelCount = 6, masterChannels = channelCount) {
	const source = createAudioSource({ id: 'programme', sampleRate: 48_000, frameCount: 384_000, channelCount });
	const voice = createAudioTrack({ id: 'voice', name: 'Voice', clipIds: ['clip'] });
	const base = createSoundscaperProject({ id: `tracktion-surround-${channelCount}-${masterChannels}`, masterChannels, sources: [source],
		tracks: [voice], clips: [createAudioClip({ id: 'clip', sourceId: source.id, durationFrames: source.frameCount })] });
	const master = { kind: 'master' } as const;
	const group = { kind: 'mixer-node', id: 'surround' } as const;
	const strip: MixerStripV21 = { id: group.id, name: 'Surround', gain: .5, pan: 0, mute: false, solo: false, collapsed: false,
		effectsActive: true, effects: [], channelCount, color: '#405060' };
	const identity = Array.from({ length: channelCount }, (_, index) => index);
	const direct = [...identity].reverse();
	const send = identity.map(index => index % 2 === 0 ? (index + 1) % channelCount : -1);
	const narrow = masterChannels === 2 ? [channelCount - 1, channelCount - 3] : null;
	const edges: MixerEdgeV21[] = [
		{ id: 'voice-group', kind: 'assignment', source: { kind: 'track', id: voice.id }, destination: group,
			position: 'post-fader', level: 1, enabled: true, channelMap: direct },
		{ id: 'voice-send', kind: 'send', source: { kind: 'track', id: voice.id }, destination: group,
			position: 'pre-fader', level: .125, enabled: true, channelMap: send },
		{ id: 'group-master', kind: 'assignment', source: group, destination: master,
			position: 'post-fader', level: 1, enabled: true, channelMap: narrow ?? [] },
		...base.mixer.edges.filter(edge => edge.source.kind === 'master'),
	];
	const project = createSoundscaperProject({ ...base, mixer: { ...base.mixer, groups: [strip], edges },
		automationLanes: [{ id: 'send-level', address: { kind: 'edge', edgeId: 'voice-send', parameterId: 'level' },
			timebase: 'absolute-samples', points: [{ id: 'a', position: 0, value: .125 }, { id: 'b', position: surroundRouteStep, value: .5 }],
			segments: [{ kind: 'hold' }] },
			{ id: 'group-gain', address: { kind: 'strip', strip: group, parameterId: 'gain' }, timebase: 'absolute-samples',
				points: [{ id: 'left', position: 0, value: .5 }, { id: 'right', position: source.frameCount, value: .5 }],
				segments: [{ kind: 'linear' }] }],
	});
	const input = identity.map(index => (index + 1) / 128);
	const output = (level: number) => (narrow ?? identity).map(index => (input[direct[index]!]! + (input[send[index]!] ?? 0) * level) * .5);
	return { project, source, input, before: output(.125), after: output(.5) };
}

export function implicitSurroundProject(mode: typeof implicitSurroundRoutes[number]) {
	const widerMix = mode === 'quad into 5.1';
	const width = mode === 'direct mono Main' ? 1 : mode === 'direct quad Main' ? 4 : widerMix ? 6 : 2;
	const { project, source, input } = tracktionSurroundProject(6, width);
	const master = { kind: 'master' } as const;
	const mainId = project.mixer.outputs.find(output => output.role === 'main')!.id;
	const direct = mode.startsWith('direct');
	const destination = direct ? { kind: 'output' as const, id: mainId } : master;
	const edges = project.mixer.edges.map(edge => edge.id === 'group-master' ? { ...edge, destination, channelMap: [] } : edge);
	const groups = [...project.mixer.groups];
	const quad = { kind: 'mixer-node', id: 'quad' } as const;
	if (widerMix) {
		groups.push({ ...groups[0]!, id: quad.id, name: 'Quad', gain: .25, channelCount: 4 });
		edges.push({ id: 'voice-quad', kind: 'assignment', source: { kind: 'track', id: 'voice' }, destination: quad,
			position: 'post-fader', level: 1, enabled: true, channelMap: [0, 1, 2, 3] },
		{ id: 'quad-master', kind: 'assignment', source: quad, destination: master,
			position: 'post-fader', level: 1, enabled: true, channelMap: [] });
	}
	const programme = (level: number) => [...input].reverse()
		.map((value, channel) => (value + (channel % 2 === 0 ? input[channel + 1]! * level : 0)) * .5);
	const output = (level: number) => {
		const wide = programme(level);
		const [left, right, center, , rearLeft, rearRight] = wide as [number, number, number, number, number, number];
		if (widerMix) return [input[0]!, input[1]!, 0, 0, input[2]!, input[3]!].map((value, channel) => wide[channel]! + value * .25);
		if (width === 1) return [Math.SQRT1_2 * (left + right) + center + .5 * (rearLeft + rearRight)];
		if (width === 4) return [left + Math.SQRT1_2 * center, right + Math.SQRT1_2 * center, rearLeft, rearRight];
		return [left + Math.SQRT1_2 * (center + rearLeft), right + Math.SQRT1_2 * (center + rearRight)];
	};
	const leftMonitor = (level: number) => {
		if (direct) return programme(level)[0]!;
		const mix = output(level);
		return widerMix ? .5 * (mix[0]! + Math.SQRT1_2 * (mix[2]! + mix[4]!)) : mix[0]!;
	};
	const id = `tracktion-implicit-surround-${implicitSurroundRoutes.indexOf(mode)}`;
	return { project: createSoundscaperProject({ ...project, id, mixer: { ...project.mixer, edges, groups } }), source, input,
		before: output(.125), after: output(.5), monitorBefore: leftMonitor(.125), monitorAfter: leftMonitor(.5) };
}

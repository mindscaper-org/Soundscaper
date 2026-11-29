/* SPDX-License-Identifier: AGPL-3.0-only */

import type { MixerEdgeV21, MixerStripV21 } from '../../../src/common/editor/mixer-graph-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../../../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';

export const surroundRouteStep = 48_013;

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

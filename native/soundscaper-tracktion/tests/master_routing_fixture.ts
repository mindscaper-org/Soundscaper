/* SPDX-License-Identifier: AGPL-3.0-only */

import type { MixerEdgeV21, MixerStripV21 } from '../../../src/common/editor/mixer-graph-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../../../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';

export const masterRoutingChangeFrame = 48_013;

export function tracktionMasterRoutingProject({ muteMaster = false, viaBuses = false, auxiliaryMasterInput = false } = {}) {
	const source = createAudioSource({ id: 'tone', sampleRate: 48_000, frameCount: 576_000, channelCount: 2 });
	const base = createSoundscaperProject({ id: 'master-routes', sources: [source],
		tracks: [createAudioTrack({ id: 'voice', name: 'Voice', clipIds: ['clip'] })],
		clips: [createAudioClip({ id: 'clip', sourceId: source.id, durationFrames: source.frameCount })] });
	const master = { kind: 'master' } as const;
	const voice = { kind: 'track', id: 'voice' } as const;
	const cue = { kind: 'mixer-node', id: 'cue' } as const;
	const group = { kind: 'mixer-node', id: 'group' } as const;
	const main = { kind: 'output', id: base.mixer.outputs[0]!.id } as const;
	const bus = (id: string, name: string): MixerStripV21 => ({ id, name, gain: 1, color: '#405060', pan: 0, mute: false,
		solo: false, collapsed: false, effectsActive: true, effects: [], channelCount: 2 });
	const route = (id: string, from: MixerEdgeV21['source'], to: MixerEdgeV21['destination'], level: number,
		channelMap: readonly number[], position: MixerEdgeV21['position'] = 'post-fader'): MixerEdgeV21 => ({
		id, kind: 'assignment', source: from, destination: to, position, level, enabled: true, channelMap,
	});
	const pre = route('master-pre', master, viaBuses ? cue : main, .25, [1, 0], 'pre-fader');
	const project = createSoundscaperProject({ ...base,
		master: { ...base.master, gain: .5, mute: muteMaster, effects: [{ id: 'invert', type: 'audacity-invert', enabled: true, params: {} }] },
		mixer: { ...base.mixer,
			groups: viaBuses ? [bus(group.id, 'Music')] : [],
			cues: viaBuses ? [bus(cue.id, 'Cue')] : [],
			edges: [
				...(viaBuses && auxiliaryMasterInput ? [route('voice-group', voice, group, .25, [-1, 1])] : []),
				...base.mixer.edges.filter(edge => edge.source.kind !== 'master'),
				viaBuses ? { ...pre, kind: 'send' as const } : pre,
				route('master-post-left', master, viaBuses ? group : main, .5, [0, -1]),
				route('master-post-right', master, main, .25, [-1, 1]),
				...(viaBuses ? [route('cue-main', cue, main, 1, [0, 1]), route('group-main', group, main, 1, [0, 1])] : []),
			],
		},
		automationLanes: [{ id: 'master-pre-level', address: { kind: 'edge', edgeId: pre.id, parameterId: 'level' },
			timebase: 'absolute-samples', points: [{ id: 'first', position: 0, value: .25 },
				{ id: 'second', position: masterRoutingChangeFrame, value: .75 }], segments: [{ kind: 'hold' }] }],
	});
	return { project, source };
}

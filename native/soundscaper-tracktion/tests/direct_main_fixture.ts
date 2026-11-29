/* SPDX-License-Identifier: AGPL-3.0-only */

import type { MixerEdgeV21, MixerStripV21 } from '../../../src/common/editor/mixer-graph-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../../../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';

export const directMainChangeFrame = 48_013;

export function tracktionDirectMainProject({ muteMaster = false, directOnly = false } = {}) {
	const source = createAudioSource({ id: 'tone', sampleRate: 48_000, frameCount: 576_000, channelCount: 2 });
	const base = createSoundscaperProject({ id: 'direct-main', sources: [source],
		tracks: [createAudioTrack({ id: 'voice', name: 'Voice', gain: .5, clipIds: ['clip'] })],
		clips: [createAudioClip({ id: 'clip', sourceId: source.id, durationFrames: source.frameCount })] });
	const voice = { kind: 'track', id: 'voice' } as const;
	const music = { kind: 'mixer-node', id: 'music' } as const;
	const main = { kind: 'output', id: base.mixer.outputs[0]!.id } as const;
	const group: MixerStripV21 = { id: music.id, name: 'Music', gain: 1, color: '#405060', pan: 0, mute: false,
		solo: false, collapsed: false, effectsActive: true, effects: [], channelCount: 2 };
	const route = (id: string, from: MixerEdgeV21['source'], to: MixerEdgeV21['destination'], level: number,
		channelMap: readonly number[], position: MixerEdgeV21['position'] = 'post-fader'): MixerEdgeV21 => ({
		id, kind: 'assignment', source: from, destination: to, position, level, enabled: true, channelMap,
	});
	const project = createSoundscaperProject({ ...base,
		master: { ...base.master, gain: .5, mute: muteMaster, effects: [{ id: 'invert', type: 'audacity-invert', enabled: true, params: {} }] },
		mixer: { ...base.mixer, groups: [group],
			edges: [
				...(directOnly ? [] : base.mixer.edges.map(edge => edge.source.kind === 'master' ? { ...edge, level: .5 } : edge)),
				route('voice-music', voice, music, .5, [0, 1]),
				route('voice-main', voice, main, .25, [1, 0], 'pre-fader'),
				route('music-main', music, main, .5, [-1, 1]),
			],
		},
		automationLanes: [{ id: 'direct-level', address: { kind: 'edge', edgeId: 'voice-main', parameterId: 'level' },
			timebase: 'absolute-samples', points: [{ id: 'first', position: 0, value: .25 },
				{ id: 'second', position: directMainChangeFrame, value: .75 }], segments: [{ kind: 'hold' }] }],
	});
	return { project, source };
}

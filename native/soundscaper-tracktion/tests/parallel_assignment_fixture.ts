/* SPDX-License-Identifier: AGPL-3.0-only */

import type { MixerEdgeV21, MixerStripV21 } from '../../../src/common/editor/mixer-graph-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../../../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';

export const assignmentChangeFrame = 48_013;

export function tracktionParallelAssignmentProject({ mutedPreFader = false, customMaps = false } = {}) {
	const source = createAudioSource({ id: 'tone', sampleRate: 48_000, frameCount: 576_000, channelCount: 2 });
	const base = createSoundscaperProject({ id: 'parallel-assignments', sources: [source],
		tracks: [createAudioTrack({ id: 'voice', name: 'Voice', gain: .5, mute: mutedPreFader, clipIds: ['clip'] })],
		clips: [createAudioClip({ id: 'clip', sourceId: source.id, durationFrames: source.frameCount })] });
	const voice = { kind: 'track', id: 'voice' } as const;
	const dialogue = { kind: 'mixer-node', id: 'dialogue' } as const;
	const music = { kind: 'mixer-node', id: 'music' } as const;
	const master = { kind: 'master' } as const;
	const group = (id: string, name: string, gain: number): MixerStripV21 => ({
		id, name, gain, color: '#405060', pan: 0, mute: false, solo: false, collapsed: false, effectsActive: true, effects: [], channelCount: 2,
	});
	const assignment = (id: string, from: MixerEdgeV21['source'], to: MixerEdgeV21['destination'], level: number,
		map = [0, 1]): MixerEdgeV21 => ({
		id, kind: 'assignment', source: from, destination: to, position: 'post-fader', level, enabled: true,
		channelMap: customMaps ? map : [0, 1],
	});
	const project = createSoundscaperProject({ ...base, mixer: { ...base.mixer,
		groups: [group(dialogue.id, 'Dialogue', .5), group(music.id, 'Music', .25)],
		edges: [
			...base.mixer.edges.filter(edge => edge.source.kind === 'master')
				.map(edge => customMaps ? { ...edge, channelMap: [1, 0] } : edge),
			...(mutedPreFader ? [{ ...assignment('voice-music-send', voice, music, .125), kind: 'send' as const, position: 'pre-fader' as const }] : []),
			assignment('voice-dialogue', voice, dialogue, .5, [1, 0]),
			assignment('voice-music', voice, music, .25, [0]),
			mutedPreFader ? { ...assignment('voice-master', voice, master, .125), position: 'pre-fader' as const }
				: assignment('voice-master', voice, master, .25, [-1, 1]),
			assignment('dialogue-music', dialogue, music, 1, [1, 1]),
			assignment('dialogue-master', dialogue, master, .5, [-1, 0]),
			assignment('music-master', music, master, .75, []),
		],
	}, automationLanes: [{ id: 'music-branch-level', address: { kind: 'edge', edgeId: 'voice-music', parameterId: 'level' },
		timebase: 'absolute-samples', points: [{ id: 'first', position: 0, value: .25 },
			{ id: 'second', position: assignmentChangeFrame, value: .75 }], segments: [{ kind: 'hold' }] }] });
	return { project, source };
}

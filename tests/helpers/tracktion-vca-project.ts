/* SPDX-License-Identifier: AGPL-3.0-only */

import type { MixerEdgeV21 } from '../../src/common/editor/mixer-graph-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../../src/soundscaper/editor-project.ts';

export function tracktionVcaProject() {
	const source = createAudioSource({ id: 'tone', sampleRate: 48_000, frameCount: 576_000, channelCount: 2 });
	const base = createSoundscaperProject({ id: 'tracktion-vcas', sources: [source],
		tracks: [createAudioTrack({ id: 'voice', name: 'Voice', gain: .5, clipIds: ['clip'] })],
		clips: [createAudioClip({ id: 'clip', sourceId: source.id, durationFrames: source.frameCount, sourceDurationFrames: source.frameCount })] });
	const voice = { kind: 'track', id: 'voice' } as const;
	const master = { kind: 'master' } as const;
	const bus = (id: string) => ({ kind: 'mixer-node', id } as const);
	const strip = (id: string, name: string) => ({ id, name, color: '#405060', gain: 1, pan: 0, mute: false, solo: false,
		collapsed: false, effectsActive: true, effects: [], channelCount: 2 });
	const route = (id: string, source: MixerEdgeV21['source'], destination: MixerEdgeV21['destination'],
		kind: MixerEdgeV21['kind'], position: MixerEdgeV21['position']) => ({ id, source, destination, kind, position,
		level: 1, enabled: true, channelMap: [0, 1] });
	const project = createSoundscaperProject({ ...base, mixer: { ...base.mixer,
		groups: [strip('group', 'Group')], sends: [strip('pre', 'Pre'), strip('post', 'Post')],
		vcas: [
			{ id: 'programme', name: 'Programme control', gain: .5, mute: false, members: [voice, bus('group')] },
			{ id: 'overall', name: 'Overall control', gain: .5, mute: false, members: [voice, bus('post'), master] },
		],
		edges: [
			...base.mixer.edges.filter(edge => edge.source.kind !== 'track'),
			route('voice-group', voice, bus('group'), 'assignment', 'post-fader'),
			route('voice-pre', voice, bus('pre'), 'send', 'pre-fader'),
			route('voice-post', voice, bus('post'), 'send', 'post-fader'),
			...['group', 'pre', 'post'].map(id => route(`${id}-master`, bus(id), master, 'assignment', 'post-fader')),
		],
	} });
	return { project, source };
}

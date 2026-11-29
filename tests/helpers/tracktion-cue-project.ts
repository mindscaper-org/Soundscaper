/* SPDX-License-Identifier: AGPL-3.0-only */

import type { MixerEdgeV21, MixerStripV21 } from '../../src/common/editor/mixer-graph-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../../src/soundscaper/editor-project.ts';

export function tracktionCueProject() {
	const source = createAudioSource({ id: 'tone', sampleRate: 48_000, frameCount: 576_000, channelCount: 2 });
	const base = createSoundscaperProject({ id: 'tracktion-cues', sources: [source],
		tracks: [createAudioTrack({ id: 'voice', name: 'Voice', clipIds: ['clip'] })],
		clips: [createAudioClip({ id: 'clip', sourceId: source.id, durationFrames: source.frameCount, sourceDurationFrames: source.frameCount })] });
	const voice = { kind: 'track', id: 'voice' } as const;
	const master = { kind: 'master' } as const;
	const cue = { kind: 'mixer-node', id: 'dialogue' } as const;
	const monitor = { kind: 'mixer-node', id: 'monitor' } as const;
	const output = { kind: 'output', id: 'control-room' } as const;
	const strip = (id: string, name: string, gain: number): MixerStripV21 => ({ id, name, color: '#405060', gain, pan: 0,
		mute: false, solo: false, collapsed: false, effectsActive: true, effects: [], channelCount: 2 });
	const route = (id: string, source: MixerEdgeV21['source'], destination: MixerEdgeV21['destination'],
		kind: MixerEdgeV21['kind'], position: MixerEdgeV21['position']): MixerEdgeV21 => ({ id, source, destination, kind, position,
		level: 1, enabled: true, channelMap: [0, 1] });
	const project = createSoundscaperProject({ ...base, mixer: { ...base.mixer,
		outputs: [{ id: output.id, name: 'Control room', role: 'control-room', channelCount: 2 }, ...base.mixer.outputs],
		cues: [strip(cue.id, 'Dialogue Cue', .25), strip(monitor.id, 'Monitor Cue', 1)],
		edges: [
			route('master-monitor', master, output, 'assignment', 'post-fader'),
			...base.mixer.edges,
			route('voice-cue', voice, cue, 'send', 'pre-fader'),
			route('cue-master', cue, master, 'assignment', 'post-fader'),
			route('voice-monitor', voice, monitor, 'send', 'post-fader'),
			route('monitor-output', monitor, output, 'assignment', 'post-fader'),
		],
	}, automationLanes: [{ id: 'cue-fader', address: { kind: 'strip', strip: cue, parameterId: 'gain' }, timebase: 'absolute-samples',
		points: [{ id: 'start', position: 0, value: .5 }, { id: 'end', position: source.frameCount, value: .5 }], segments: [{ kind: 'hold' }] }] });
	return { project, source };
}

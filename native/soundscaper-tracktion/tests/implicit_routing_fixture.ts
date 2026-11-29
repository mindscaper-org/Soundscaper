/* SPDX-License-Identifier: AGPL-3.0-only */

import type { MixerEdgeV21, MixerStripV21 } from '../../../src/common/editor/mixer-graph-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../../../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';

export const implicitRoutingModes = ['assignment', 'send', 'nested-send', 'mono-pre-fader', 'mono-master', 'mono-output', 'direct-mono-output'] as const;
export const implicitRoutingStep = 96_013;

export function implicitRoutingProject(mode: typeof implicitRoutingModes[number]) {
	const monoSource = mode === 'mono-pre-fader';
	const implicitMain = mode === 'mono-output' || mode === 'direct-mono-output';
	const monoMaster = mode === 'mono-master' || implicitMain;
	const nestedSend = mode === 'nested-send';
	const source = createAudioSource({ id: 'tone', sampleRate: 48_000, channelCount: monoSource ? 1 : 2, frameCount: 480_000 });
	const clip = createAudioClip({ id: 'clip', sourceId: source.id, durationFrames: source.frameCount });
	const voice = createAudioTrack({ id: 'voice', name: 'Voice', clipIds: [clip.id], mute: mode === 'send' || nestedSend || monoSource });
	const base = createSoundscaperProject({ id: `implicit-routing-${mode}`, masterChannels: monoMaster ? 1 : 2,
		sources: [source], tracks: [voice], clips: [clip] });
	const master = { kind: 'master' } as const;
	const bus = { kind: 'mixer-node', id: 'bus' } as const;
	const next = { kind: 'mixer-node', id: 'next' } as const;
	const main = base.mixer.edges.find(edge => edge.source.kind === 'master')!;
	// Keep a valid output path while the listener switches off the implicit route.
	const silent = { ...base.mixer.edges.find(edge => edge.source.kind === 'track')!, level: 0 };
	const assignment = mode === 'assignment' || monoMaster;
	const strip: MixerStripV21 = { id: bus.id, name: 'Return', gain: 1, pan: monoSource ? 0 : 1,
		channelCount: monoSource ? 2 : 1, color: '#405060', mute: false, solo: false, collapsed: false, effectsActive: true, effects: [] };
	const sourceRoute: MixerEdgeV21 = { id: 'implicit', kind: assignment ? 'assignment' : 'send',
		source: { kind: 'track', id: voice.id }, destination: mode === 'direct-mono-output' ? main.destination : monoMaster ? master : bus,
		position: assignment ? 'post-fader' : 'pre-fader', level: 1, enabled: true, channelMap: [] };
	const busOut: MixerEdgeV21 = { id: 'bus-master', kind: 'assignment', source: bus, destination: master,
		position: 'post-fader', level: 1, enabled: true, channelMap: monoSource ? [0, 1] : [0, 0] };
	const downstream: MixerEdgeV21[] = nestedSend
		? [{ ...sourceRoute, id: 'bus-next', source: bus, destination: next }, { ...busOut, source: next }]
		: monoMaster ? [] : [busOut];
	const project = createSoundscaperProject({ ...base,
		master: { ...base.master, pan: mode === 'mono-master' ? 1 : 0 },
		mixer: { ...base.mixer, groups: mode === 'assignment' ? [strip] : [],
			sends: nestedSend ? [strip, { ...strip, id: next.id, name: 'Next return', gain: .5, pan: -1 }] : assignment ? [] : [strip],
			edges: [sourceRoute, silent, ...downstream, mode === 'mono-output' ? { ...main, channelMap: [] } : main],
		},
		automationLanes: [{ id: 'implicit-level', address: { kind: 'edge', edgeId: sourceRoute.id, parameterId: 'level' },
			timebase: 'absolute-samples', points: [{ id: 'start', position: 0, value: 1 }, { id: 'step', position: implicitRoutingStep, value: .5 }],
			segments: [{ kind: 'hold' }] }],
	});
	const stereoSum = .125 - .0625;
	const programme = monoSource ? [.125 * Math.SQRT1_2, .125 * Math.SQRT1_2] : nestedSend ? [stereoSum / 2, 0]
		: implicitMain ? [.125, -.0625] : monoMaster ? [stereoSum / 2, stereoSum / 2] : [0, stereoSum];
	const delivery = monoMaster ? [(programme[0]! + programme[1]!) / 2] : programme;
	return { project, source, programme, delivery };
}

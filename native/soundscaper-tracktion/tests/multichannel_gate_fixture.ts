/* SPDX-License-Identifier: AGPL-3.0-only */

import type { MixerEdgeV21 } from '../../../src/common/editor/mixer-graph-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../../../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';

export const multichannelGateCases = ['5.1 clip self detection', 'stereo Master self detection', 'summed 5.1 key', 'wide key into stereo', '32-channel key'] as const;
export const gateStep = 36_019;
const sampleRate = 48_000;
const frameCount = 96_000;
export const gateParameters = { threshold: -12, rangeDb: -20, attack: .002, release: .02, hold: .007 };

export function multichannelGateProject(mode: typeof multichannelGateCases[number], includeClipGate = true) {
	const maximum = mode === '32-channel key';
	const stereo = mode === 'stereo Master self detection' || mode === 'wide key into stereo';
	const keyed = mode === 'summed 5.1 key' || mode === 'wide key into stereo' || maximum;
	const clipGate = mode === '5.1 clip self detection';
	const summed = mode === 'summed 5.1 key';
	const frames = maximum ? 64_000 : frameCount;
	const width = stereo ? 2 : maximum ? 32 : 6;
	const inputWidth = mode === 'stereo Master self detection' ? 6 : width;
	const master = { kind: 'master' } as const;
	const params = gateParameters;
	const effect = { id: 'gate', type: 'gate', enabled: true, params };
	const makeTake = (id: string, name: string, channels: number, sample: (channel: number, frame: number) => number) => {
		const source = createAudioSource({ id, name, sampleRate, frameCount: frames, channelCount: channels });
		const clip = createAudioClip({ id: `${id}-clip`, title: name, sourceId: id, durationFrames: frames,
			effects: id === 'programme' && clipGate && includeClipGate ? [effect] : [] });
		const track = createAudioTrack({ id, name, clipIds: [clip.id], mute: id === 'key' && summed });
		const pcm = Array.from({ length: channels }, (_, channel) => Float32Array.from({ length: frames }, (_, frame) => sample(channel, frame)));
		return { source, track, clip, pcm };
	};
	const programme = makeTake('programme', 'Programme', inputWidth, (channel, frame) => {
		if (frame < 544) return 0;
		if (!keyed && channel === inputWidth - 1 && frame >= 12_001 && frame < gateStep) return -.5;
		return (1 + channel % 7) / 128;
	});
	const takes = [programme];
	const destination = { kind: 'effect-sidechain', strip: master, effectId: effect.id } as const;
	const edges: MixerEdgeV21[] = [{ id: 'programme-out', kind: 'assignment', source: { kind: 'track', id: programme.track.id },
		destination: master, position: 'post-fader', level: 1, enabled: true, channelMap: [] }];
	if (keyed) {
		const keyWidth = maximum ? 32 : 6;
		const key = makeTake('key', 'Rear detector', keyWidth, (channel, frame) => {
			if (channel === keyWidth - 1 && frame >= 12_001 && frame < 51_000) return .5;
			return summed && channel === 0 ? -.75 : 0;
		});
		takes.push(key);
		edges.push({ id: 'rear-key', kind: 'sidechain', source: { kind: 'track', id: key.track.id }, destination, enabled: true,
			position: summed ? 'pre-fader' : 'post-fader', level: .75,
			channelMap: summed ? [-1, -1, keyWidth - 1, -1, -1, -1] : [] });
	}
	if (summed) {
		const opposing = makeTake('opposing', 'Mono detector', 1, (_channel, frame) => frame >= 12_001 && frame < 21_003 ? -.125 : 0);
		takes.push(opposing);
		edges.push({ id: 'opposing-key', kind: 'sidechain', source: { kind: 'track', id: opposing.track.id },
			destination, enabled: true, position: 'pre-fader', level: 1, channelMap: [] });
	}
	for (const take of takes.slice(1)) {
		edges.push({ id: `${take.track.id}-silent-out`, kind: 'assignment', source: { kind: 'track', id: take.track.id },
			destination: master, position: 'post-fader', level: 0, enabled: true, channelMap: Array<number>(width).fill(-1) });
	}
	const base = createSoundscaperProject({ id: `wide-gate-${multichannelGateCases.indexOf(mode)}`, sampleRate, masterChannels: width,
		sources: takes.map(take => take.source), clips: takes.map(take => take.clip), tracks: takes.map(take => take.track) });
	const project = createSoundscaperProject({ ...base, mixer: { ...base.mixer, edges: [...edges, ...base.mixer.edges.filter(edge => edge.source.kind === 'master')] },
		master: { ...base.master, effects: clipGate ? [] : [effect] },
		automationLanes: keyed ? [{ id: 'key-level', address: { kind: 'edge', edgeId: 'rear-key', parameterId: 'level' },
			timebase: 'absolute-samples', points: [{ id: 'start', position: 0, value: .75 }, { id: 'step', position: gateStep, value: .375 }],
			segments: [{ kind: 'hold' }] }] : [],
	});
	const expected = programme.pcm.slice(0, width).map(plane => plane.slice());
	const threshold = 10 ** (params.threshold / 20), closedGain = 10 ** (params.rangeDb / 20);
	const attack = Math.exp(-1 / (params.attack * sampleRate)), release = Math.exp(-1 / (params.release * sampleRate));
	const holdFrames = Math.round(params.hold * sampleRate);
	let envelope = closedGain, hold = 0;
	for (let frame = 0; frame < frames; frame++) {
		const activeKey = frame >= 12_001 && frame < 51_000 ? .5 * (frame < gateStep ? .75 : .375) : 0;
		const opposingKey = summed && frame >= 12_001 && frame < 21_003 ? -.125 : 0;
		const peak = keyed ? Math.abs(activeKey + opposingKey) : Math.abs(programme.pcm[inputWidth - 1]![frame]!);
		hold = peak >= threshold ? holdFrames : Math.max(0, hold - 1);
		const target = peak >= threshold || hold > 0 ? 1 : closedGain;
		envelope = target + (target > envelope ? attack : release) * (envelope - target);
		for (const plane of expected) plane[frame] = plane[frame]! * envelope;
	}
	return { project, source: programme.source, pcm: programme.pcm, takes, expected };
}

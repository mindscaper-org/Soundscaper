/* SPDX-License-Identifier: AGPL-3.0-only */

import { createParallelDynamics } from '../../../src/common/editor/engine/parallel-stack-effects-dynamics.ts';
import type { MixerEdgeV21 } from '../../../src/common/editor/mixer-graph-v21.ts';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';

const sampleRate = 48_000;
const frameCount = 28_633;
const keyStep = 19_417;

export const savedLimiterCases = [
	{ label: 'zero-lookahead track', scope: 'track', programme: 2, output: 2, key: 0, lookahead: 0 },
	{ label: 'fractional-lookahead 5.1 clip', scope: 'clip', programme: 6, output: 6, key: 0, lookahead: .013781 },
	{ label: 'stereo Master with 5.1 self detection', scope: 'master', programme: 6, output: 2, key: 0, lookahead: .02381 },
	{ label: 'stereo Master with a 32-channel detector', scope: 'master', programme: 2, output: 2, key: 32, lookahead: .01331 },
	{ label: '32-channel Master and detector at maximum lookahead', scope: 'master', programme: 32, output: 32, key: 32, lookahead: .1 },
	{ label: '5.1 Master with an explicitly silent detector', scope: 'master', programme: 6, output: 6, key: 6, lookahead: .00791, silent: true },
] as const;

export function savedLimiterProject(scenario: typeof savedLimiterCases[number]) {
	const params = { ceiling: -12.041199826559248, lookahead: scenario.lookahead, release: .023 };
	const effect = { id: 'saved-limiter', type: 'limiter', enabled: true, params };
	const source = { id: 'programme', sampleRate, channelCount: scenario.programme, frameCount };
	const pcm = Array.from({ length: scenario.programme }, (_, channel) => Float32Array.from({ length: frameCount }, (_, frame) => {
		if (channel === scenario.programme - 1 && frame >= 3401 && frame < 5555) return -.75;
		if (frame >= 9793 && frame < 10_013) return 0;
		return (channel + 1) / 512;
	}));
	const keySource = { id: 'detector', sampleRate, channelCount: scenario.key, frameCount };
	const keyPcm = Array.from({ length: scenario.key }, (_, channel) => Float32Array.from({ length: frameCount }, (_, frame) =>
		channel === scenario.key - 1 && !('silent' in scenario) && frame >= 7143 && frame < 23_007 ? -.875 : 0));
	const keyed = scenario.key !== 0;
	const clip = { id: 'clip', sourceId: source.id, durationFrames: frameCount, sourceDurationFrames: frameCount,
		effects: scenario.scope === 'clip' ? [effect] : [] };
	const keyClip = { id: 'key-clip', sourceId: keySource.id, durationFrames: frameCount, sourceDurationFrames: frameCount };
	const project = createSoundscaperProject({ sampleRate, masterChannels: scenario.output, sources: keyed ? [source, keySource] : [source],
		clips: keyed ? [clip, keyClip] : [clip],
		tracks: [{ id: 'programme', name: 'Programme', clipIds: ['clip'], effects: scenario.scope === 'track' ? [effect] : [] },
			...(keyed ? [{ id: 'detector', name: 'Detector', mute: true, clipIds: ['key-clip'] }] : [])],
	});
	const master = { kind: 'master' } as const;
	const edges: MixerEdgeV21[] = project.mixer.edges.map(edge => edge.source.kind !== 'track' ? edge
		: edge.source.id === keySource.id ? { ...edge, level: 0, channelMap: Array<number>(scenario.output).fill(-1) }
			: { ...edge, channelMap: [] });
	if (keyed) edges.push({ id: 'key-feed', kind: 'sidechain', source: { kind: 'track', id: keySource.id },
		destination: { kind: 'effect-sidechain', strip: master, effectId: effect.id },
		enabled: true, position: 'pre-fader', level: 1, channelMap: [] });
	const saved = createSoundscaperProject({ ...project, mixer: { ...project.mixer, edges },
		master: { ...project.master, effects: scenario.scope === 'master' ? [effect] : [] },
		automationLanes: !keyed ? [] : [{ id: 'key-level', address: { kind: 'edge', edgeId: 'key-feed', parameterId: 'level' },
			timebase: 'absolute-samples', points: [{ id: 'start', position: 0, value: 1 }, { id: 'step', position: keyStep, value: .5 }],
			segments: [{ kind: 'hold' }] }],
	});
	const delay = Math.ceil(scenario.lookahead * sampleRate);
	const extent = frameCount + delay;
	const input = pcm.map(plane => {
		const padded = new Float32Array(extent);
		padded.set(plane);
		return padded;
	});
	const detector = keyed ? keyPcm.map(plane => Float32Array.from({ length: extent }, (_, frame) =>
		(plane[frame] ?? 0) * (frame < keyStep ? 1 : .5))) : undefined;
	const output = input.map(() => new Float32Array(extent));
	createParallelDynamics('limiter', params, sampleRate, pcm.length).processBlock(input, output, extent, detector);
	return { project: saved, source, pcm, keySource, keyPcm, expected: output.slice(0, scenario.output).map(plane => plane.slice(delay)) };
}

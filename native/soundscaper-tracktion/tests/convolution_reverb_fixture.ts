/* SPDX-License-Identifier: AGPL-3.0-only */

import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';

export const convolutionReverbCases = [
	{ label: 'mono clip', scope: 'clip', following: null, width: 1, sampleRate: 48_000, mix: .73, decay: .135, preDelay: .00375 },
	{ label: 'mono clip with flat clip EQ', scope: 'clip', following: 'clip', width: 1, sampleRate: 48_000, mix: .73, decay: .135, preDelay: .00375 },
	{ label: 'mono clip with flat track EQ', scope: 'clip', following: 'track', width: 1, sampleRate: 48_000, mix: .73, decay: .135, preDelay: .00375 },
	{ label: 'mono track with a transparent Gate', scope: 'track', following: 'track', width: 1, sampleRate: 48_000, mix: .63, decay: .11, preDelay: .003761 },
	{ label: 'stereo track at 44.1 kHz', scope: 'track', following: null, width: 2, sampleRate: 44_100, mix: .84, decay: .297, preDelay: .006217 },
	{ label: 'stereo Master at 96 kHz', scope: 'master', following: null, width: 2, sampleRate: 96_000, mix: 1, decay: .1023, preDelay: 0 },
	{ label: 'dry mono track', scope: 'track', following: null, width: 1, sampleRate: 48_000, mix: 0, decay: .135, preDelay: .00375 },
] as const;

type Scenario = typeof convolutionReverbCases[number];

export function convolutionReverbProject(scenario: Scenario) {
	const { sampleRate, scope, following, width, mix, decay, preDelay } = scenario;
	const frameCount = 4201;
	const source = { id: 'room-source', sampleRate, channelCount: width, frameCount };
	const reverb = { id: 'room', type: 'reverb', enabled: true, params: { mix, decay, preDelay } };
	const transparent = scope === 'track'
		? { id: 'gate', type: 'noise-gate', enabled: true, params: { rangeDb: 0, lookahead: 0 } }
		: { id: 'eq', type: 'eq', enabled: true, params: { bands: [], outputGain: 0 } };
	const effectsAt = (target: string) => [...(scope === target ? [reverb] : []), ...(following === target ? [transparent] : [])];
	const project = createSoundscaperProject({ sampleRate, sources: [source],
		clips: [{ id: 'room-clip', sourceId: source.id, durationFrames: frameCount, effects: effectsAt('clip') }],
		tracks: [{ id: 'programme', name: 'Programme', clipIds: ['room-clip'], effects: effectsAt('track') }],
		master: { effects: effectsAt('master') },
	});
	const sparks = [[{ frame: 513, gain: .5 }, { frame: frameCount - 2, gain: -.25 }],
		[{ frame: 661, gain: -.375 }, { frame: frameCount - 17, gain: .125 }]];
	const pcm = sparks.slice(0, width).map(impulses => {
		const plane = new Float32Array(frameCount);
		for (const { frame, gain } of impulses) plane[frame] = gain;
		return plane;
	});
	const end = frameCount + (mix === 0 ? 0 : Math.ceil((preDelay + decay) * sampleRate));
	const expected = newRoomResponse(scenario, sparks, end);
	const savedSource = project.sources[0];
	if (savedSource?.kind !== 'audio') throw new Error('Expected an audio source in the Reverb fixture.');
	return { project, source: savedSource, pcm, expected, end };
}

function newRoomResponse({ sampleRate, width, mix, decay, preDelay }: Scenario,
	sparks: ReadonlyArray<readonly { frame: number; gain: number }[]>, frames: number) {
	const length = Math.round(decay * sampleRate);
	const response = [0, 1].map(channel => {
		let seed = 0x1234567 + channel * 997;
		return Float32Array.from({ length }, (_, index) => {
			seed = (seed * 16_807) % 2_147_483_647;
			return (seed / 1_073_741_823.5 - 1) * (1 - index / length) ** 2;
		});
	});
	const power = response.reduce((sum, channel) => sum + channel.reduce((total, sample) => total + sample ** 2, 0), 0);
	const scale = 10 ** (-58 / 20) * 44_100 / sampleRate / Math.sqrt(power / (2 * length));
	const delay = Math.fround(preDelay) * sampleRate;
	const first = Math.floor(delay), fraction = delay - first;
	return response.map((ir, channel) => {
		const output = new Float64Array(frames);
		for (const { frame, gain } of sparks[width === 1 ? 0 : channel]!) {
			output[frame]! += gain * (1 - mix) * (mix === 0 && width === 1 ? Math.SQRT1_2 : 1);
			if (mix === 0) continue;
			for (const [index, sample] of ir.entries()) {
				const position = frame + first + index;
				output[position]! += (1 - fraction) * sample * gain * scale * mix;
				if (fraction && position + 1 < output.length) output[position + 1]! += fraction * sample * gain * scale * mix;
			}
		}
		return new Float32Array(output);
	});
}

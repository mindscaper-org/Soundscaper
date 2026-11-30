/* SPDX-License-Identifier: AGPL-3.0-only */

import { createAudioSource } from '../../../src/common/editor/project-media-factory.ts';
import { createVocoderProcessor } from '../../../src/common/editor/first-party-effects/standard/vocoder-dsp.ts';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';

export const vocoderCases = [
	{ scope: 'clip', width: 1, sampleRate: 44_100, params: { bands: 34, distance: 13, noiseLevel: 25, radarLevel: 36 }, tail: 1_281 },
	{ scope: 'track', width: 2, sampleRate: 48_000, params: { outputMode: 'both-channels', outputGain: -8, carrierLevel: 64 }, tail: 0 },
	{ scope: 'master', width: 6, sampleRate: 96_000, params: { outputMode: 'right-only', bands: 240, noiseLevel: 13,
		distance: 40, radarFrequency: 98, radarLevel: 20, outputGain: -9 }, tail: 0 },
] as const;

export function vocoderProject({ scope, width, sampleRate, params, tail }: (typeof vocoderCases)[number]) {
	const source = createAudioSource({ id: 'carrier', sampleRate, channelCount: width, frameCount: 11_093 });
	const end = source.frameCount + tail;
	const phase = (frame: number, hz: number) => 2 * Math.PI * frame * hz / sampleRate;
	const input = Array.from({ length: width }, (_, channel) => Float32Array.from({ length: end }, (_, frame) => {
		if (frame < 480 || frame >= source.frameCount) return 0;
		const sample = channel === 0 ? .32 * Math.sin(phase(frame, 410)) * (.65 + .35 * Math.cos(phase(frame, 13)))
			: channel === 1 ? .27 * Math.sin(phase(frame, 421)) + .19 * Math.cos(phase(frame, 893))
				: (.0625 + channel * .023) * Math.sin(phase(frame, 620 + channel * 71));
		return Math.round(sample * 32_768) / 32_768;
	}));
	const effect = { id: 'vocoder', type: 'vocoder', params, enabled: true };
	const project = createSoundscaperProject({ sampleRate, masterChannels: Math.max(2, width), sources: [source],
		clips: [{ id: 'clip', sourceId: source.id, durationFrames: source.frameCount, effects: scope === 'clip' ? [effect] : [] }],
		tracks: [{ id: 'track', name: 'Voice and carrier', clipIds: ['clip'], pan: width === 1 ? -1 : 0,
			effects: scope === 'track' ? [effect] : [] }], master: { effects: scope === 'master' ? [effect] : [] },
	});
	const expected = input.map(() => new Float32Array(end));
	createVocoderProcessor({ sampleRate, channelCount: width, params }).processBlock(input, expected, end);
	if (width === 1) expected.push(new Float32Array(end));
	return { project, source, expected, end, pcm: input.map(plane => plane.subarray(0, source.frameCount)) };
}

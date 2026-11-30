/* SPDX-License-Identifier: AGPL-3.0-only */

import { RateConvertedNoiseReductionProcessor } from '../../../src/common/editor/audacity-effects/rate-converted-noise-reduction.ts';
import { captureAudacityNoiseProfile } from '../../../src/common/editor/audacity-effects/spectral.js';
import { initializePffft } from '../../../src/common/editor/pffft.js';
import { createAudioSource } from '../../../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';

export const noiseReductionCases = [
	{ scope: 'track', width: 2, rate: 48_000, profileRate: 48_000, output: 'reduce', reductionDb: 18 },
	{ scope: 'clip', width: 1, rate: 44_100, profileRate: 48_000, output: 'residue', reductionDb: 26 },
	{ scope: 'master', width: 6, rate: 96_000, profileRate: 44_100, output: 'reduce', reductionDb: 24 },
	{ scope: 'track', width: 2, rate: 48_000, profileRate: 48_000, output: 'reduce', reductionDb: 0 },
] as const;

const ceiling = 32768;
const quantize = (value: number) => Math.round(value * ceiling) / ceiling;
const sine = (frame: number, freq: number, rate: number) => Math.sin(2 * Math.PI * frame * freq / rate);

export async function noiseReductionProject({ scope, width, rate, profileRate, output, reductionDb }: (typeof noiseReductionCases)[number]) {
	await initializePffft();
	const noise = (frame: number, sampleRate: number) => .061 * sine(frame, 1200, sampleRate) + .044 * sine(frame, 1800, sampleRate)
		+ .02 * sine(frame, 2500, sampleRate) + .013 * sine(frame, 460, sampleRate);
	const raw = captureAudacityNoiseProfile([Float32Array.from({ length: 12_480 }, (_, frame) =>
		quantize(noise(frame, profileRate)))], profileRate);
	const profile = { ...raw, meanPowers: Array.from(raw.meanPowers as Float32Array) };
	const sampleRate = rate;
	const source = createAudioSource({ id: 'programme', sampleRate, channelCount: width, frameCount: 21_349 });
	const params = { reductionDb, output, sensitivity: 5.7, frequencySmoothingBands: 2 };
	const effect = { id: 'noise-reduction', type: 'audacity-noise-reduction', context: { noiseProfile: profile }, params, enabled: true };
	const project = createSoundscaperProject({ sampleRate, masterChannels: Math.max(2, width), sources: [source],
		clips: [{ id: 'clip', sourceId: source.id, durationFrames: source.frameCount, effects: scope === 'clip' ? [effect] : [] }],
		tracks: [{ id: 'track', name: 'Recording', clipIds: ['clip'], pan: width === 1 ? -1 : 0,
			effects: scope === 'track' ? [effect] : [] }], master: { effects: scope === 'master' ? [effect] : [] },
	});
	const processor = new RateConvertedNoiseReductionProcessor(sampleRate, params, profile);
	const latency = processor.latencyFrames;
	const end = source.frameCount + processor.tailFrames;
	const input = Array.from({ length: width }, (_, channel) => Float32Array.from({ length: end + latency }, (_, frame) => {
		if (frame < 480 || frame >= source.frameCount) return 0;
		const voiced = (frame > 4_150 && frame < 7_290) || (frame > 13_100 && frame < 17_830);
		const high = sampleRate > profileRate ? .06 * sine(frame, .46 * sampleRate, sampleRate) : 0;
		return quantize((.55 - channel * .045) * noise(frame, sampleRate) + high +
			(voiced ? .24 * sine(frame, 2560 + channel * 108, sampleRate) : 0));
	}));
	const filtered = input.map(plane => new Float32Array(plane.length));
	for (let frame = 0; frame < end + latency; frame += 251) {
		const stop = Math.min(frame + 251, end + latency);
		processor.process(input.map(plane => plane.subarray(frame, stop)), filtered.map(plane => plane.subarray(frame, stop)));
	}
	const expected = filtered.map(plane => plane.subarray(latency));
	if (width === 1) expected.push(new Float32Array(end));
	return { project, source, end, latency, expected, effect, pcm: input.map(plane => plane.subarray(0, source.frameCount)) };
}

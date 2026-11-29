/* SPDX-License-Identifier: AGPL-3.0-only */

import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';

export const savedCompressorSettings = { threshold: -29, knee: 18, ratio: 6, attack: .01, release: .16, makeupGain: -2 };
export const savedCompressorCurves = [
	{ key: 'threshold', frame: 10_051, before: -29, after: -12, shape: 'hold' },
	{ key: 'knee', frame: 22_053, before: 18, after: 3, shape: 'linear' },
	{ key: 'ratio', frame: 16_029, before: 6, after: 12, shape: 'hold' },
	{ key: 'attack', frame: 26_047, before: .01, after: .004, shape: 'hold' },
	{ key: 'release', frame: 30_061, before: .16, after: .025, shape: 'hold' },
] as const;

// Chromium and WebKit's original native node, after compensating 288 samples of latency.
export const savedCompressorReference = [[563, .03712880], [1403, .03277173], [7329, .36666334], [10_205, .01329521],
	[10_341, .17746475], [12_365, .38045469], [16_368, .04615575], [22_420, .16986957], [26_387, .16958639],
	[30_381, .50875920], [33_695, .04239660], [39_105, .50875920], [46_821, .50875920]] as const;

export function savedCompressorAutomationProject() {
	const sampleRate = 48_000, frameCount = 48_000;
	const source = { id: 'source', sampleRate, frameCount, channelCount: 2 };
	const strip = { kind: 'track', id: 'programme' } as const;
	const effect = { id: 'saved-compressor', type: 'compressor', enabled: true, params: savedCompressorSettings };
	const project = createSoundscaperProject({ sampleRate, sources: [source],
		clips: [{ id: 'clip', sourceId: source.id, durationFrames: frameCount }],
		tracks: [{ id: strip.id, name: 'Programme', clipIds: ['clip'], effects: [effect] }],
		automationLanes: savedCompressorCurves.map(({ key, frame, before, after, shape }) => ({ id: key,
			address: { kind: 'effect', strip, effectId: effect.id, parameterId: key }, timebase: 'absolute-samples',
			points: [{ id: 'start', position: 0, value: before }, { id: 'end', position: frame, value: after }],
			segments: [{ kind: shape }],
		})),
	});
	const programme = Float32Array.from({ length: frameCount }, (_, frame) => {
		if (frame < 513) return 0;
		return frame % 32 < 16 ? .75 : frame < 19_000 || frame >= 32_000 ? .0625 : .25;
	});
	return { project, source, pcm: [programme, programme.map(value => -.5 * value)] };
}

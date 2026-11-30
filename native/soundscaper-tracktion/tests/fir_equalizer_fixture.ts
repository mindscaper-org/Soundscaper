/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { createAudacityLiveProcessor } from '../../../src/common/editor/audacity-effects/live.js';
import { GRAPHIC_EQ_FREQUENCIES } from '../../../src/common/editor/audacity-effects/spectral-equalization-curves.js';
import { initializePffft } from '../../../src/common/editor/pffft.js';
import { createAudioSource } from '../../../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';
import type { SoundscaperProject } from '../../../src/soundscaper/editor-project-validation.ts';
import { pcm16Fixture } from './wave_fixture.ts';

const graphicCases = [
	{ scope: 'track', width: 2, frames: 13_013, sampleRate: 48_000, interpolation: 'bspline', filterLength: 8191 },
	{ scope: 'clip', width: 6, frames: 2_753, sampleRate: 44_100, interpolation: 'cosine', filterLength: 257 },
	{ scope: 'master', width: 2, frames: 231, sampleRate: 8_000, interpolation: 'cubic', filterLength: 255 },
	{ scope: 'track', width: 2, frames: 311, sampleRate: 96_000, interpolation: 'cubic', filterLength: 21 },
] as const;
const filterCurveCases = [
	{ scope: 'track', width: 2, frames: 9607, sampleRate: 48_000, filterLength: 4097, linearFrequencyScale: false,
		points: [{ frequency: 0, gain: -18 }, { frequency: 31, gain: -7 }, { frequency: 1100, gain: 6 }, { frequency: 20_000, gain: -27 }] },
	{ scope: 'clip', width: 6, frames: 2753, sampleRate: 44_100, filterLength: 257, linearFrequencyScale: true,
		points: [{ frequency: 0, gain: 3 }, { frequency: 1600, gain: -13 }, { frequency: 6700, gain: 7 }, { frequency: 24_000, gain: -12 }] },
	{ scope: 'master', width: 2, frames: 231, sampleRate: 8_000, filterLength: 21, linearFrequencyScale: false, points: [] },
] as const;

export function graphicEqProject(scenario: typeof graphicCases[number] = graphicCases[0]) {
	const { interpolation, filterLength } = scenario;
	const gains = GRAPHIC_EQ_FREQUENCIES.map((_, index) => ((index * 19 + 3) % 39) * .5 - 9);
	return equalizerProject(scenario, 'audacity-graphic-eq', { gains, interpolation, filterLength });
}

export function filterCurveEqProject(scenario: typeof filterCurveCases[number] = filterCurveCases[0]) {
	const { points, linearFrequencyScale, filterLength } = scenario;
	return equalizerProject(scenario, 'audacity-filter-curve-eq', { points, linearFrequencyScale, filterLength });
}

type Geometry = Pick<typeof graphicCases[number] | typeof filterCurveCases[number], 'scope' | 'width' | 'frames' | 'sampleRate'>;

function equalizerProject({ scope, width, frames, sampleRate }: Geometry, type: string, params: Readonly<Record<string, unknown>>) {
	const source = createAudioSource({ id: 'fir-eq-source', sampleRate, channelCount: width, frameCount: frames });
	const effect = { id: 'fir-eq', type, enabled: true, params };
	const project = createSoundscaperProject({ sampleRate, masterChannels: width, sources: [source],
		clips: [{ id: 'clip', sourceId: source.id, durationFrames: frames, effects: scope === 'clip' ? [effect] : [] }],
		tracks: [{ id: 'track', clipIds: ['clip'], effects: scope === 'track' ? [effect] : [] }],
		master: { effects: scope === 'master' ? [effect] : [] },
	});
	const processor = createAudacityLiveProcessor(type, sampleRate, params);
	const latency = processor.latencyFrames;
	const input = Array.from({ length: width }, (_, channel) => {
		const plane = new Float32Array(frames + latency);
		for (let frame = 0; frame < frames; frame++) {
			const sample = .052 * Math.sin(2 * Math.PI * (440 + 81 * channel) * frame / sampleRate);
			plane[frame] = Math.round(sample * 32_768) / 32_768;
		}
		plane[3 + 7 * channel] = .375;
		plane[frames - 19 - channel] = -.625;
		return plane;
	});
	const output = input.map(plane => new Float32Array(plane.length));
	for (let start = 0; start < frames + latency; start += 213) {
		const end = Math.min(start + 213, frames + latency);
		processor.process(input.map(plane => plane.subarray(start, end)), output.map(plane => plane.subarray(start, end)));
	}
	return { project, source, pcm: input.map(plane => plane.subarray(0, frames)), expected: output.map(plane => plane.subarray(latency)) };
}

type Render = (project: SoundscaperProject, source: ReturnType<typeof graphicEqProject>['source'], start: number,
	end: number, options: Readonly<{ wave: Buffer }>) => Promise<Buffer>;

export async function assertFirEqualizerRenders(context: TestContext, render: Render): Promise<void> {
	await initializePffft();
	for (const scenario of [...graphicCases, ...filterCurveCases]) {
		const name = 'interpolation' in scenario ? `Graphic EQ ${scenario.interpolation}`
			: `Filter Curve EQ ${scenario.linearFrequencyScale ? 'linear' : 'log'}`;
		await context.test(`${name} ${scenario.scope} at ${scenario.sampleRate} Hz (${scenario.filterLength} taps)`, async () => {
			const { project, source, pcm, expected } = 'interpolation' in scenario ? graphicEqProject(scenario) : filterCurveEqProject(scenario);
			const output = await render(project, source, 0, source.frameCount, { wave: pcm16Fixture(pcm, source.sampleRate) });
			for (const [channel, plane] of expected.entries()) {
				for (const [frame, sample] of plane.entries()) {
					const actual = output.readFloatLE((frame * scenario.width + channel) * 4);
					assert.ok(Math.abs(actual - sample) < 2e-6, `channel ${channel}, frame ${frame}: ${actual} versus ${sample}`);
				}
			}
		});
	}
}

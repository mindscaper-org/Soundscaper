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

const cases = [
	{ scope: 'track', width: 2, frames: 13_013, sampleRate: 48_000, interpolation: 'bspline', filterLength: 8191 },
	{ scope: 'clip', width: 6, frames: 2_753, sampleRate: 44_100, interpolation: 'cosine', filterLength: 257 },
	{ scope: 'master', width: 2, frames: 231, sampleRate: 8_000, interpolation: 'cubic', filterLength: 255 },
	{ scope: 'track', width: 2, frames: 311, sampleRate: 96_000, interpolation: 'cubic', filterLength: 21 },
] as const;

export function graphicEqProject(scenario: typeof cases[number] = cases[0]) {
	const { scope, width, frames, sampleRate, interpolation, filterLength } = scenario;
	const source = createAudioSource({ id: 'graphic-eq-source', sampleRate, channelCount: width, frameCount: frames });
	const gains = GRAPHIC_EQ_FREQUENCIES.map((_, index) => ((index * 19 + 3) % 39) * .5 - 9);
	const params = { gains, interpolation, filterLength };
	const effect = { id: 'graphic-eq', type: 'audacity-graphic-eq', enabled: true, params };
	const project = createSoundscaperProject({ sampleRate, masterChannels: width, sources: [source],
		clips: [{ id: 'clip', sourceId: source.id, durationFrames: frames, effects: scope === 'clip' ? [effect] : [] }],
		tracks: [{ id: 'track', clipIds: ['clip'], effects: scope === 'track' ? [effect] : [] }],
		master: { effects: scope === 'master' ? [effect] : [] },
	});
	const processor = createAudacityLiveProcessor('audacity-graphic-eq', sampleRate, params);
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

export async function assertGraphicEqRenders(context: TestContext, render: Render): Promise<void> {
	await initializePffft();
	for (const scenario of cases) {
		await context.test(`${scenario.interpolation} ${scenario.scope} at ${scenario.sampleRate} Hz (${scenario.filterLength} taps)`, async () => {
			const { project, source, pcm, expected } = graphicEqProject(scenario);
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

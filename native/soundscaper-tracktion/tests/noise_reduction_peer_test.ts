/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { noiseReductionCases, noiseReductionProject } from './noise_reduction_fixture.ts';
import { renderLegacyRouting } from './routing_render_fixture.ts';
import { pcm16Fixture } from './wave_fixture.ts';

for (const scenario of noiseReductionCases) test(`Tracktion renders Noise Reduction on the ${scenario.width}-channel ${scenario.scope} at ${scenario.rate} Hz with a ${scenario.profileRate} Hz profile and ${scenario.reductionDb} dB of reduction`, async () => {
	const { project, source, end, expected, pcm } = await noiseReductionProject(scenario);
	const data = await renderLegacyRouting(project, source, 0, end, { wave: pcm16Fixture(pcm, source.sampleRate) });
	for (const [channel, plane] of expected.entries()) {
		let error = 0;
		for (const [frame, sample] of plane.entries()) {
			const actual = data.readFloatLE((frame * expected.length + channel) * 4);
			error = Math.max(error, Math.abs(actual - sample));
		}
		assert.ok(error < .000005, `channel ${channel}, maximum Noise Reduction error ${error}`);
	}
});

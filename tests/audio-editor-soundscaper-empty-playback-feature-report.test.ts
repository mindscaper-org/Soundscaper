/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

void test('reopened dry playback and delivery reuse the empty compatibility report', async context => {
	const { controller, open, playback, render, store } = await audioRenderCustody(context);
	const frameCount = 128;
	const voice = createAudioSource({ id: 'voice', sampleRate: 48_000, frameCount, channelCount: 2 });
	const clip = createAudioClip({ id: 'programme', sourceId: voice.id, durationFrames: frameCount });
	const track = createAudioTrack({ id: 'voice-track', clipIds: [clip.id] });
	const project = createSoundscaperProject({ id: 'archive-empty-playback-report', sampleRate: 48_000,
		sources: [voice], clips: [clip], tracks: [track] });
	const pcm = [0.125, -0.375].map(level => createFixtureSamples(frameCount, (frame) => frame === 0 ? -0 : level));
	await open(project, new Map([[voice.id, pcm]]));
	const current = controller.project;
	assert.ok(validateSoundscaperProject(current));
	assert.deepEqual(current.featureRequirements.requirements, []);
	const setAdd = Set.prototype.add;
	let policyIdInsertions = 0;
	const observed = context.mock.method(Set.prototype, 'add', function (this: Set<unknown>, value: unknown) {
		if (typeof value === 'string' && new Error().stack?.includes('at featureIdSet')) policyIdInsertions += 1;
		return setAdd.call(this, value);
	});
	const projectors = [playback.projectForPlayback, playback.projectForAudioRenderedFallbackDelivery,
		playback.projectForVideoRenderedFallbackDelivery];
	let reports: ReturnType<typeof playback.projectForPlayback>['featureRequirementsReport'][];
	try {
		reports = projectors.map(projectFor => {
			const result = projectFor(current);
			assert.deepEqual(result.project.mixer, current.mixer);
			assert.deepEqual(result.requiredAudioSourceIds, []);
			if ('requiredVideoSourceIds' in result) assert.deepEqual(result.requiredVideoSourceIds, []);
			return result.featureRequirementsReport;
		});
	} finally { observed.mock.restore(); }
	assert.deepEqual(reports[0], { schemaVersion: 1, format: 'soundscaper-project', compatible: true,
		counts: { available: 0, unavailable: 0, unknown: 0 }, items: [] });
	assert.ok(Object.isFrozen(reports[0]?.items) && Object.isFrozen(reports[0]?.counts));
	assert.throws(() => playback.projectForPlayback({ ...current, title: 42 }), /title/u);
	const output = await render(frameCount);
	const leftOutput = pcm[0]!.slice();
	leftOutput[0] = 0;
	assertPcmChannelsEqual(output, [leftOutput, pcm[1]!], 'exact dry stereo output');
	assertPcmChannelsEqual(await readCustodyPcm(store, voice), pcm, 'exact signed-zero source');
	context.diagnostic(`${policyIdInsertions} capability IDs rebuilt across three dry projections`);
	assert.equal(policyIdInsertions, 0);
	assert.strictEqual(reports[1], reports[0]);
	assert.strictEqual(reports[2], reports[0]);
});

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperPlaybackProjectService } from '../src/soundscaper/editor-project-playback.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('reopened Play and delivery reuse the admitted empty feature manifest', context => {
	const sources = createFixtureArray(128, (index) => createAudioSource({
		id: `source-${index}`, sampleRate: 48_000, frameCount: 48, channelCount: 1,
	}));
	const clip = createAudioClip({ id: 'published-clip', sourceId: sources.at(-1)!.id, durationFrames: 48 });
	const project = createSoundscaperProject({
		id: 'feature-manifest-admission', sampleRate: 48_000, sources, clips: [clip],
		tracks: [createAudioTrack({ id: 'published-track', clipIds: [clip.id] })],
	});
	const reopened = structuredClone(project);
	assert.deepEqual(reopened.featureRequirements.requirements, []);
	const observedSource = reopened.sources.at(-1)!;
	const service = createSoundscaperPlaybackProjectService();
	const set = Map.prototype.set;
	let admissions = 0;
	const measured = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
		if (value === observedSource && new Error().stack?.includes('at sourceMap')) ++admissions;
		return set.call(this, key, value);
	});
	try {
		for (const projectForRender of [service.projectForPlayback, service.projectForAudioRenderedFallbackDelivery,
			service.projectForVideoRenderedFallbackDelivery]) {
			const result = projectForRender(reopened);
			assert.ok(result.featureRequirementsReport);
			assert.equal(result.project.clips[0]?.sourceId, observedSource.id);
			assert.equal(result.project.sources.length, 128);
		}
	} finally { measured.mock.restore(); }
	assert.equal(admissions, 6);
	assert.deepEqual(reopened, project);
	const { schemaVersion, requirements } = reopened.featureRequirements;
	assert.throws(() => service.projectForPlayback({ ...reopened, featureRequirements: { requirements, schemaVersion } }),
		/requirements are not in exact reconciled form/u);
});

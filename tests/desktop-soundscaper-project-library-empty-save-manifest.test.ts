/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { createTestTempDirectory } from './helpers/test-temp-directory.ts';
import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

test('ordinary Desktop Save avoids reindexing an empty validated feature manifest', { timeout: 15_000 }, async context => {
	const appDataPath = await createTestTempDirectory(context, 'soundscaper-empty-save-manifest-');
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, onLeaseLost: () => undefined, testControl: null,
		owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-empty-manifest' },
	});
	try {
		const sources = createFixtureArray(1_024, (index) => createAudioSource({ id: `save-audio-${String(index)}`,
			name: `Field recording ${String(index + 1)}`, frameCount: 48_000, sampleRate: 48_000, channelCount: 1 }));
		const first = sources[0];
		assert.ok(first);
		const clip = createAudioClip({ id: 'clip', sourceId: first.id, durationFrames: 48_000 });
		const track = createAudioTrack({ id: 'track', clipIds: [clip.id] });
		const project = createSoundscaperProject({ id: 'large-save-inventory', title: 'Field recordings', sources, tracks: [track], clips: [clip] });
		assert.deepEqual(project.featureRequirements, { schemaVersion: 2, requirements: [] });
		const session = main.openSession(handshake);
		const publicationId = 'c'.repeat(48);
		const request = { publicationId, expectedMetadataRevision: 0, expectedProject: null, project, bodies: [] };
		await assert.rejects(session.beginPublication({ ...request, project: { ...project,
			featureRequirements: { requirements: [], schemaVersion: 2 },
		} }), /requirements are not in exact reconciled form/u);

		const set: (this: Map<unknown, unknown>, key: unknown, value: unknown) => Map<unknown, unknown> = Map.prototype.set;
		let sourceIndexPasses = 0;
		let featureValidationPasses = 0;
		const observe = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
			if (key === first.id) {
				const stack = new Error().stack;
				if (stack?.includes('at sourceMap ')) {
					sourceIndexPasses++;
					if (stack.includes('at validateFreezeRequirements ')) featureValidationPasses++;
				}
			}
			return set.call(this, key, value);
		});
		try { assert.deepEqual((await session.beginPublication(request)).requiredBodyIndexes, []); }
		finally { observe.mock.restore(); }
		const saved = await session.finishPublication({ publicationId });
		assert.equal(saved.document, JSON.stringify(project));
		const { projectsRoot } = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
		assert.equal(await readFile(join(projectsRoot, saved.project.metadataFile), 'utf8'), saved.document);
		assert.deepEqual(await main.openSession(handshake).readProjectBundle(project.id), saved);
		context.diagnostic(`Feature manifest source-index entries during Begin: ${String(sourceIndexPasses * project.sources.length)} (${String(featureValidationPasses)} validation passes)`);
		assert.equal(featureValidationPasses, 3);
	} finally { await main.close(); }
});

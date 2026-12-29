/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardDocument, clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureBytes, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

void test('fresh and unchanged Scape opens inspect decoded documents without copying their opaque media', async context => {
	const { controller, store, archive } = await audioRenderCustody(context);
	const sender = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await sender.close(); });
	const source = createAudioSource({ id: 'media', sampleRate: 48_000, frameCount: 64, channelCount: 1 });
	const clip = createAudioClip({ id: 'programme', sourceId: source.id, timelineStartFrame: 32, durationFrames: 64 });
	const pcm = createFixtureSamples(64, (frame) => frame === 5 ? -0 : (frame % 11 - 5) / 32);
	const opaque = createFixtureBytes(256 * 1024, (index) => index % 251);
	const project = createSoundscaperProject({
		id: 'scape-inspection-copy', title: 'Reel A', sources: [source], clips: [clip],
		tracks: [createAudioTrack({ id: 'voice', clipIds: [clip.id] })], opaqueExtensions: { media: opaque },
	});
	const writer = await sender.beginSourceWrite(source.storageKey, source);
	await writer.write([pcm]); await writer.commit();
	const saved = await archive.exportScapeProject(project, sender);
	assert.ok(saved.blob);
	const file = new File([saved.blob], 'Reel A.sscape');

	const clone = structuredClone;
	let admissionCopyBytes = 0;
	const observed = context.mock.method(globalThis, 'structuredClone', <T>(value: T, options?: StructuredSerializeOptions): T => {
		if (value && typeof value === 'object' && 'id' in value && value.id === project.id
			&& 'opaqueExtensions' in value && value.opaqueExtensions && typeof value.opaqueExtensions === 'object'
			&& 'media' in value.opaqueExtensions && value.opaqueExtensions.media instanceof Uint8Array
			&& new Error().stack?.includes('at loadScapeProjectDocument')) {
			admissionCopyBytes += value.opaqueExtensions.media.byteLength;
		}
		return clone(value, options);
	});
	try {
		const decision = () => assert.fail('A fresh or unchanged Scape open needs no collision choice.');
		const first = await controller.actions.project.openScapeFile(file, decision);
		assert.ok(first && typeof first === 'object' && !('cancelled' in first));
		const firstDocument = clipboardProject(controller.project);
		assert.deepEqual(clipboardDocument(firstDocument), clipboardDocument(project));
		const before = await store.listProjects();
		const reopened = await controller.actions.project.openScapeFile(file, decision);
		assert.ok(reopened && typeof reopened === 'object' && !('cancelled' in reopened));
		assert.deepEqual(clipboardProject(controller.project), firstDocument);
		assert.deepEqual(await store.listProjects(), before);
	} finally { observed.mock.restore(); }
	assertPcmChannelsEqual(await readCustodyPcm(store, source), [pcm], 'unchanged imported PCM with signed zero');
	const extensions = clipboardProject(await store.loadProject(project.id)).opaqueExtensions;
	assert.ok(extensions && typeof extensions === 'object' && !Array.isArray(extensions) && 'media' in extensions);
	assert.deepEqual(extensions.media, opaque);
	context.diagnostic(`Opaque binary copied by document admission during two real Scape opens: ${String(admissionCopyBytes)} bytes`);
	assert.equal(admissionCopyBytes, opaque.byteLength * 2, 'one detached document per import, with no additional inspection copies');
});

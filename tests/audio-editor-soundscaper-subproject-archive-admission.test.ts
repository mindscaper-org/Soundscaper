/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioEditorFileService } from '../src/common/editor/file-service.js';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { readSubprojectLinks, subprojectFileReference } from '../src/common/editor/subprojects.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { nativeSidecarFixture } from './helpers/framescaper-native-sidecar-fixture.ts';
import { createNodeWebAudioEngineFactory } from './helpers/node-web-audio-engine.ts';
import { controllerSession } from './helpers/soundscaper-controller-session.ts';

void test('Insert Scape Subproject admits private decoded documents without duplicating opaque media', async context => {
	const archive = createSoundscaperScapeNativeRuntime();
	const donor = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await donor.close(); });
	const sampleRate = 48_000;
	const samples = [-0.15625, 0.15625, -0];
	const pcm = Float32Array.from({ length: 128 }, (_, frame) => samples[frame % samples.length]!);
	const opaque = Uint8Array.from({ length: 256 * 1024 }, (_, index) => index % 251);
	const source = createAudioSource({ id: 'external-child-voice', sampleRate, frameCount: pcm.length, channelCount: 1 });
	const clip = createAudioClip({ id: 'spoken', sourceId: source.id, durationFrames: pcm.length });
	const child = createSoundscaperProject({ id: 'linked-child', title: 'Linked child', sampleRate, masterChannels: 1,
		sources: [source], clips: [clip], tracks: [createAudioTrack({ id: 'voice', clipIds: [clip.id] })],
		opaqueExtensions: { media: opaque } });
	const writer = await donor.beginSourceWrite(source.storageKey, source);
	await writer.write([pcm]);
	await writer.commit();
	const saved = await archive.exportScapeProject(child, donor);
	assert.ok(saved.blob);
	const file = await nativeSidecarFixture('Linked child.sscape', new Uint8Array(await saved.blob.arrayBuffer()));
	context.after(file.close);
	const fileId = 'a'.repeat(48);
	const version = 'child-version-1';
	const fileService = createAudioEditorFileService({ bridge: { ...file.bridge, scapeFiles: {
		async recent() { return []; },
		async clear() {},
		async remember(readId: string) { assert.ok(readId); return fileId; },
		async version(id: string) { assert.equal(id, fileId); return version; },
		async open(id: string) {
			assert.equal(id, fileId);
			const descriptors: unknown = await file.bridge.chooseFiles({ purpose: 'scape' });
			assert.ok(Array.isArray(descriptors) && descriptors.length === 1);
			return { version, descriptor: descriptors[0] };
		},
	} }, fetch: file.fetch });
	const native = createNodeWebAudioEngineFactory(context);
	const { controller, store } = await controllerSession(context, { fileService, scapeProjectRuntime: archive,
		engine: native.createEngine(), engineFactory: native.createEngine });
	const parent = createSoundscaperProject({ id: 'linked-parent', title: 'Linked parent', sampleRate, masterChannels: 1 });
	await store.saveProject(parent);
	await controller.actions.project.openById(parent.id);
	const clone = structuredClone;
	let admissionCopyBytes = 0;
	const observed = context.mock.method(globalThis, 'structuredClone', <Value>(value: Value, options?: StructuredSerializeOptions): Value => {
		if (value !== null && typeof value === 'object' && 'id' in value && value.id === child.id
			&& 'opaqueExtensions' in value && value.opaqueExtensions && typeof value.opaqueExtensions === 'object'
			&& 'media' in value.opaqueExtensions && value.opaqueExtensions.media instanceof Uint8Array
			&& new Error().stack?.includes('at loadScapeProjectDocument')) admissionCopyBytes += value.opaqueExtensions.media.byteLength;
		return clone(value, options);
	});
	try { await controller.actions.subprojects.insertFile(); }
	finally { observed.mock.restore(); }
	assert.equal(file.releases.length, 3, 'choose, inspect and staging each release their own ranged read lease');
	const installed: unknown = controller.project;
	assert.ok(validateSoundscaperProject(installed));
	const [link] = readSubprojectLinks(installed);
	assert.ok(link);
	assert.equal(subprojectFileReference(link), fileId);
	assert.equal(link.title, child.title);
	assert.equal(link.projectId, child.id);
	const proxy = installed.sources.find(({ id }) => id === link.sourceId);
	assert.ok(proxy?.kind === 'audio');
	assert.deepEqual(await readCustodyPcm(store, proxy), [pcm.map(sample => sample * 0.5)]);
	await controller.actions.project.flush();
	assert.deepEqual(readSubprojectLinks(await store.loadProject(parent.id)), [link]);
	assert.equal(await store.loadProject(child.id), null);
	assert.equal(await store.getSourceMetadata(source.storageKey), null, 'the child PCM staging was removed');
	context.diagnostic(`${String(admissionCopyBytes)} bytes copied in subproject archive admission`);
	assert.equal(admissionCopyBytes, 0);
});

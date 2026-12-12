/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { unzipSync, zipSync } from 'fflate';
import { SoundscaperNativePluginStateStore } from '../desktop/soundscaper-native-plugin-state-store.ts';
import { initializeSoundscaperDesktopProjectLibraryDatabase } from '../desktop/soundscaper-project-library-database.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime, type SoundscaperScapeNativeStore } from '../src/soundscaper/editor-scape-native.ts';
import { rewriteScapeManifest, rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';

for (const damage of ['unrelated-metadata', 'missing-body-kind', 'foreign-body-kind', 'contradictory-body-id',
	'descriptor-mime', 'body-digest', 'body-bytes', 'retained-corrupt-body', 'duplicate-instance', 'inconsistent-continuity'] as const) {
	void test(`A real recovered archive reopens exact native plug-in state after ${damage}`, async context => {
		const sender = openStore(context);
		const recipient = openStore(context);
		const sourceDigest = new DataView(new ArrayBuffer(16));
		const pcm = Float32Array.of(0.125, -0.75, 0.375);
		sourceDigest.setUint32(0, pcm.length, true);
		for (const [index, sample] of pcm.entries()) sourceDigest.setFloat32(4 + index * 4, sample, true);
		const source = createAudioSource({ id: 'dialogue', sampleRate: 48_000, channelCount: 1, frameCount: pcm.length,
			contentSha256: digestBytes(new Uint8Array(sourceDigest.buffer)) });
		const writer = await sender.project.beginSourceWrite(source.storageKey, source);
		await writer.write([pcm]);
		await writer.commit();
		const original = Uint8Array.of(0, 0x33, 0x80, 0xff);
		const unrelated = Uint8Array.of(0xf8, 0x31, 0x00);
		const target = sender.bodies.put(original);
		const sibling = sender.bodies.put(unrelated);
		const project = createSoundscaperProject({ id: 'missing-native-state-body-kind', sources: [source],
			clips: [createAudioClip({ id: 'dialogue-clip', sourceId: source.id, durationFrames: pcm.length })],
			tracks: [createAudioTrack({ id: 'dialogue-track', clipIds: ['dialogue-clip'] })],
			nativePluginStates: [{ instanceId: 'native-reverb', format: 'clap', stablePluginId: 'fixture.reverb',
				binarySha256: 'a1'.repeat(32), stateBody: target, enabled: true, bypassed: false, continuity: 'live', latencySamples: 32 },
			{ instanceId: 'native-compressor', format: 'vst3', stablePluginId: 'fixture.compressor',
				binarySha256: 'b3'.repeat(32), stateBody: sibling, enabled: true, bypassed: true, continuity: 'bypass', latencySamples: 128 }],
		});
		const runtime = createSoundscaperScapeNativeRuntime();
		const archive = await runtime.exportScapeProject(project, sender.project);
		assert.ok(archive.blob);
		const originalDescriptors = archive.manifest.assets.filter(({ kind }) => kind === 'native-plugin-state');
		assert.equal(originalDescriptors.length, 2);
		const edited = await rewriteScapeProjectDocument(archive.blob, (document: unknown) => {
			const raw = document as { metadata: Record<string, unknown>; nativePluginStates: {
				stateBody: Record<string, unknown>; latencySamples: number; enabled: boolean;
			}[] };
			const first = raw.nativePluginStates[0]!;
			if (damage === 'unrelated-metadata' || damage === 'retained-corrupt-body') raw.metadata.year = 2026;
			else if (damage === 'foreign-body-kind') first.stateBody.kind = 'transcript-v1';
			else {
				if (damage === 'duplicate-instance') raw.nativePluginStates.push({ ...first, stateBody: { ...first.stateBody }, latencySamples: 99 });
				delete first.stateBody.kind;
				if (damage === 'contradictory-body-id') first.stateBody.bodyId = sibling.bodyId;
				if (damage === 'inconsistent-continuity') first.enabled = false;
			}
		});
		let input = damage === 'descriptor-mime' || damage === 'body-digest' ? await rewriteScapeManifest(edited, (manifest: unknown) => {
			const { assets } = manifest as { assets: { sourceId: string; mimeType: string; sha256: string }[] };
			const descriptor = assets.find(({ sourceId }) => sourceId === target.bodyId);
			assert.ok(descriptor);
			if (damage === 'descriptor-mime') descriptor.mimeType = 'application/octet-stream';
			else descriptor.sha256 = 'f'.repeat(64);
		}) : edited;
		if (damage === 'body-bytes' || damage === 'retained-corrupt-body') {
			const entries = unzipSync(new Uint8Array(await input.arrayBuffer()));
			const bytes = entries[`native-plugin-state/${target.sha256}.bin`];
			assert.ok(bytes);
			bytes[0] = bytes[0]! ^ 1;
			input = new Blob([Uint8Array.from(zipSync(entries, { level: 0 }))]);
		}
		if (damage === 'retained-corrupt-body') {
			await assert.rejects(runtime.importScapeProject(input, recipient.project, { recover: true }), /failed SHA-256 verification/u);
			assert.deepEqual(await recipient.project.listProjects(), []);
			assert.equal(recipient.bodies.read(target.bodyId), null);
			return;
		}
		const imported = await runtime.importScapeProject(input, recipient.project, { recover: true });
		const reopened: unknown = await recipient.project.loadProject(imported.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(reopened.clips, project.clips);
		const kindRepairs = (imported.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(({ path }) => path.endsWith('.stateBody.kind')) ?? [];
		const actualPcm: number[] = [];
		for await (const chunk of recipient.project.readSourceChunks(source.storageKey)) actualPcm.push(...chunk.channels[0]!);
		assert.deepEqual(actualPcm, [...pcm]);
		assert.deepEqual(recipient.bodies.read(sibling.bodyId), { ...sibling, bytes: unrelated });
		if (damage === 'foreign-body-kind' || damage === 'contradictory-body-id' || damage === 'descriptor-mime'
			|| damage === 'body-digest' || damage === 'body-bytes' || damage === 'inconsistent-continuity') {
			assert.deepEqual(reopened.nativePluginStates, project.nativePluginStates.slice(1));
			assert.equal(recipient.bodies.read(target.bodyId), null);
			assert.deepEqual(kindRepairs, []);
			return;
		}
		if (damage === 'duplicate-instance') {
			assert.deepEqual(reopened.nativePluginStates, [project.nativePluginStates[1], { ...project.nativePluginStates[0], latencySamples: 99 }]);
			assert.deepEqual(recipient.bodies.read(target.bodyId), { ...target, bytes: original });
			assert.deepEqual(kindRepairs, []);
			return;
		}
		assert.deepEqual(recipient.bodies.read(target.bodyId), { ...target, bytes: original });
		assert.deepEqual(reopened.nativePluginStates, project.nativePluginStates);
		const exported = await runtime.exportScapeProject(reopened, recipient.project);
		assert.deepEqual(exported.manifest.assets.filter(({ kind }) => kind === 'native-plugin-state'), originalDescriptors);
		assert.deepEqual(kindRepairs.map(({ path, reasonCode }) => [path, reasonCode]), damage === 'missing-body-kind'
			? [['nativePluginStates[0].stateBody.kind', 'data-reset']] : []);
	});
}

function openStore(context: TestContext) {
	const local = createSoundscaperEphemeralProjectStore();
	const database = new DatabaseSync(':memory:');
	context.after(async () => { try { await local.close(); } finally { database.close(); } });
	initializeSoundscaperDesktopProjectLibraryDatabase(database);
	const bodies = new SoundscaperNativePluginStateStore(database);
	const native: SoundscaperScapeNativeStore = {
		getNativePluginStateBodyMetadata: id => bodies.read(id),
		loadNativePluginStateBody: id => bodies.read(id)?.bytes ?? null,
		persistNativePluginStateBody(bytes, expected) {
			const state = bodies.put(bytes);
			assert.deepEqual(state, expected);
			return state;
		},
	};
	const project = new Proxy(local as typeof local & SoundscaperScapeNativeStore, { get(target, key) {
		const owner = Object.hasOwn(native, key) ? native : target;
		const value: unknown = Reflect.get(owner, key, owner);
		return typeof value === 'function' ? value.bind(owner) : value;
	} });
	return { project, bodies };
}

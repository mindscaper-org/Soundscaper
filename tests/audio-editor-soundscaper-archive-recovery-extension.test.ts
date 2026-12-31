/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { BlobReader, BlobWriter, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { readSessionSnapshots } from '../src/common/editor/session-snapshots.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperScapeNativeRuntime, type SoundscaperScapeNativeStore } from '../src/soundscaper/editor-scape-native.ts';
import { isObjectValue } from '../src/common/foundation/object-value.ts';

const damageErrors = {
	corrupt: /native-plugin-state\/.*failed SHA-256 verification/u,
	missing: /missing native-plugin-state\//u,
	'CRC-damaged': /Invalid CRC32/u,
};

for (const damage of ['corrupt', 'missing', 'CRC-damaged'] as const) for (const live of [false, true]) {
	void test(`archive recovery checks a ${damage} plug-in body owned by the ${live ? 'live project' : 'discarded snapshot'}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const recipient = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); await recipient.close(); });
		const sources = ['unavailable', 'surviving'].map(id => createAudioSource({ id, frameCount: 2, sampleRate: 48_000, channelCount: 1 }));
		for (const source of sources) {
			const writer = await sender.beginSourceWrite(source.id, source);
			await writer.write([Float32Array.of(0.25, 0.5)]);
			await writer.commit();
		}
		const bytes = Uint8Array.of(1, 7, 255);
		const sha256 = digestBytes(bytes);
		const bodyId = `native-plugin-state:${sha256}`;
		const native: SoundscaperScapeNativeStore = {
			getNativePluginStateBodyMetadata: id => id === bodyId ? { byteLength: bytes.byteLength, sha256 } : null,
			loadNativePluginStateBody: id => id === bodyId ? bytes : null,
		};
		const archiveSender = new Proxy(sender as typeof sender & SoundscaperScapeNativeStore, { get(target, key) {
			const owner = Object.hasOwn(native, key) ? native : target;
			const value: unknown = Reflect.get(owner, key, owner);
			return typeof value === 'function' ? value.bind(owner) : value;
		} });
		let project = createSoundscaperProject({ id: 'snapshot-extension-corruption', sources,
			tracks: [createAudioTrack({ id: 'track', clipIds: ['missing-clip', 'healthy-clip'] })],
			clips: [createAudioClip({ id: 'missing-clip', sourceId: 'unavailable', durationFrames: 2 }),
				createAudioClip({ id: 'healthy-clip', sourceId: 'surviving', durationFrames: 2, timelineStartFrame: 2 })],
			nativePluginStates: [{ instanceId: 'plugin', format: 'vst3', stablePluginId: 'test.plugin', binarySha256: 'ab'.repeat(32),
				stateBody: { kind: 'native-plugin-state', bodyId, sha256, byteLength: bytes.byteLength },
				enabled: true, bypassed: false, continuity: 'live', latencySamples: 0 }],
		});
		project = applySoundscaperProjectCommand(project, { type: 'project/snapshot-create', id: 'snapshot', name: 'Original mix', createdAt: '2026-11-17T10:00:00Z' });
		if (!live) project = applySoundscaperProjectCommand(project, { type: 'native-plugin-state/remove', instanceId: 'plugin' });
		project = applySoundscaperProjectCommand(project, { type: 'clip/remove', clipId: 'missing-clip' });
		const runtime = createSoundscaperScapeNativeRuntime();
		const exported = await runtime.exportScapeProject(project, archiveSender);
		assert.ok(exported.blob);
		const unavailable = exported.manifest.assets.find(asset => asset.sourceId === 'unavailable');
		const pluginBody = exported.manifest.assets.find(asset => asset.sourceId === bodyId);
		assert.ok(unavailable && pluginBody);
		const archive = await damageArchive(exported.blob, unavailable.entry, pluginBody.entry, damage);
		const imported = runtime.importScapeProject(archive, recipient, { recover: true });
		if (live) {
			await assert.rejects(imported, damageErrors[damage]);
			assert.deepEqual(await recipient.listProjects(), []);
			return;
		}
		const recovered = await imported;
		const document: unknown = recovered.project;
		assert.ok(validateSoundscaperProject(document));
		assert.deepEqual(readSessionSnapshots(document), []);
		assert.deepEqual(document.clips.map(clip => clip.id), ['healthy-clip']);
		assert.deepEqual(document.nativePluginStates, []);
		const changes: unknown = recovered.recoveryChanges;
		assert.ok(Array.isArray(changes));
		assert.ok(changes.some((change: unknown) => isObjectValue(change)
			&& 'path' in change && change.path === 'metadata.sessionSnapshots[0]'));
		assert.deepEqual(await recipient.loadProject(document.id), document);
	});
}

async function damageArchive(input: Blob, omit: string, plugin: string, damage: keyof typeof damageErrors) {
	const reader = new ZipReader(new BlobReader(input));
	const writer = new ZipWriter(new BlobWriter(), { level: 0 });
	try {
		let pluginOffset: number | undefined;
		for (const entry of await reader.getEntries()) {
			if (entry.directory || entry.filename === omit || damage === 'missing' && entry.filename === plugin) continue;
			const body = await entry.getData(new Uint8ArrayWriter());
			if (entry.filename === plugin && damage === 'corrupt') body[0] = 4;
			const written = await writer.add(entry.filename, new Uint8ArrayReader(body));
			if (entry.filename === plugin) pluginOffset = written.offset;
		}
		const archive = await writer.close();
		if (damage !== 'CRC-damaged') return archive;
		assert.ok(pluginOffset !== undefined);
		const bytes = new Uint8Array(await archive.arrayBuffer());
		const local = new DataView(bytes.buffer, pluginOffset);
		assert.equal(local.getUint32(0, true), 0x0403_4b50);
		const payloadStart = pluginOffset + 30 + local.getUint16(26, true) + local.getUint16(28, true);
		bytes[payloadStart] ^= 1;
		return new Blob([bytes]);
	} finally { await reader.close(); }
}

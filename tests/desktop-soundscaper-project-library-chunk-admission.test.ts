/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { fixtureSha256 } from './helpers/fixture-sha256.ts';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { freezeRelativeFileForSoundscaperDesktopLibraryBinding } from '../desktop/soundscaper-project-library-media-binding.ts';
import { createSoundscaperDesktopProjectLibraryContentAddressedBodies } from '../desktop/soundscaper-project-library-transfer-contract.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { allocateTestTempDirectory } from './helpers/test-temp-directory.ts';

test('native Freeze upload snapshots bytes only after accepting the owner and stream position', async context => {
	const chunkFrames = 16_384;
	const chunks = 16;
	const frameCount = chunks * chunkFrames;
	const chunkBytes = 4 + chunkFrames * 4;
	const pcm = new Uint8Array(chunks * chunkBytes);
	const samples = new DataView(pcm.buffer);
	for (let offset = 0; offset < pcm.byteLength; offset += chunkBytes) {
		samples.setUint32(offset, chunkFrames, true);
		samples.setFloat32(offset + 4, offset === 0 ? -0 : offset / pcm.byteLength, true);
	}
	const sha = fixtureSha256(pcm);
	const input = createAudioSource({ id: 'editor-source', frameCount, channelCount: 1 });
	const frozen = createAudioSource({ ...input, id: 'frozen-source', storageKey: 'native-freeze', chunkFrames, contentSha256: sha });
	const clip = createAudioClip({ id: 'frozen-clip', sourceId: input.id, durationFrames: frameCount });
	const track = createAudioTrack({ id: 'frozen-track', clipIds: [clip.id], audioFreeze: {
		schemaVersion: 1, capturePosition: 'post-insert-pre-strip', derivedSourceId: frozen.id, renderStartFrame: 0,
		renderFrameCount: frameCount, inputDigestSha256: sha, automationDigestSha256: sha, rackDigestSha256: sha, freshnessDigestSha256: sha,
	} });
	const project = createSoundscaperProject({ id: 'native-chunk-capture', title: 'Accepted bytes', sources: [input, frozen],
		tracks: [track], clips: [clip], sequences: [{ id: 'main-sequence', trackIds: [track.id] }], primarySequenceId: 'main-sequence' });
	const bodies = createSoundscaperDesktopProjectLibraryContentAddressedBodies(project);
	const body = bodies[0];
	assert.ok(body);
	assert.equal(body.byteLength, pcm.byteLength);
	const appDataPath = await allocateTestTempDirectory('soundscaper-chunk-admission-');
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, onLeaseLost: () => undefined, testControl: null,
		owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-chunk-admission' },
	}).catch(async (error: unknown) => {
		await rm(appDataPath, { recursive: true, force: true }).catch(() => undefined);
		throw error;
	});
	context.after(async () => {
		try { await main.close(); } finally { await rm(appDataPath, { recursive: true, force: true }); }
	});
	const session = main.openSession(handshake);
	const other = main.openSession(handshake);
	const publicationId = 'c'.repeat(48);
	assert.deepEqual((await session.beginPublication({ publicationId, expectedMetadataRevision: 0, expectedProject: null,
		project, bodies })).requiredBodyIndexes, [0]);
	const midpoint = pcm.length / 2;
	const head = pcm.slice(0, midpoint);
	const tail = pcm.slice(midpoint);
	const sources = new Set<ArrayBufferLike>([head.buffer, tail.buffer, pcm.buffer]);
	const slice = Uint8Array.prototype.slice;
	const copied: number[] = [];
	const observe = context.mock.method(Uint8Array.prototype, 'slice', function (this: Uint8Array, start?: number, end?: number) {
		if (sources.has(this.buffer)) copied.push(this.byteLength);
		return slice.call(this, start, end);
	});
	try {
		const first = { publicationId, bodyIndex: 0, offset: 0, bytes: head };
		await assert.rejects(other.writePublicationChunk(first), /does not belong/u);
		await assert.rejects(session.writePublicationChunk({ ...first, offset: 4 }), /must be sequential/u);
		const writing = session.writePublicationChunk(first);
		const repeated = assert.rejects(session.writePublicationChunk(first), /already pending/u);
		head.fill(0xff);
		assert.deepEqual(await writing, { bodyIndex: 0, nextOffset: midpoint, complete: false });
		await repeated;
		await assert.rejects(session.writePublicationChunk({ ...first, offset: midpoint, bytes: pcm }), /exceeds its declared body/u);
		const completing = session.writePublicationChunk({ ...first, offset: midpoint, bytes: tail });
		tail.fill(0xff);
		assert.deepEqual(await completing, { bodyIndex: 0, nextOffset: pcm.length, complete: true });
		const published = await session.finishPublication({ publicationId });
		assert.deepEqual(published.bodies, bodies);
		assert.deepEqual(await session.readProjectBundle(project.id), published);
		await assert.rejects(session.writePublicationChunk(first), /does not belong/u);
	} finally { observe.mock.restore(); }
	const { managedMediaRoot } = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
	assert.deepEqual(new Uint8Array(await readFile(join(managedMediaRoot,
		freezeRelativeFileForSoundscaperDesktopLibraryBinding(body.bindingId)))), pcm);
	context.diagnostic(`Main PCM snapshot bytes: ${copied.reduce((total, size) => total + size, 0)}`);
	assert.deepEqual(copied, [head.length, tail.length]);
});

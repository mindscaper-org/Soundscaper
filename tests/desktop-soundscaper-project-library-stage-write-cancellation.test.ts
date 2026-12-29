/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash, Hash } from 'node:crypto';
import { open, readFile, readdir, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setImmediate as waitForImmediate } from 'node:timers/promises';

import { createTestTempDirectory } from './helpers/soundscaper-test-temp-directory.ts';
import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { freezeRelativeFileForSoundscaperDesktopLibraryBinding } from '../desktop/soundscaper-project-library-media-binding.ts';
import { createSoundscaperDesktopProjectLibraryContentAddressedBodies } from '../desktop/soundscaper-project-library-transfer-contract.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { deferred } from './helpers/async-test-control.ts';

test('native Save cancellation cleans up completed stage writes before hashing or syncing the retired bytes', { timeout: 15_000 }, async context => {
	const appDataPath = await createTestTempDirectory(context, 'soundscaper-stage-write-cancellation-');
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const paths = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, onLeaseLost: () => undefined, testControl: null,
		owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-stage-write-cancellation' },
	});
	try {
		const plain = createSoundscaperProject({ id: 'plain-stage', title: 'Cancelled document',
			metadata: { comments: '音形.wav · '.repeat(24_576) } });
		const plainBytes = Buffer.byteLength(JSON.stringify(plain));
		const plainSession = main.openSession(handshake);
		const documentWork = await cancelWrittenStage(context, paths.databasePath, plainBytes,
			() => assert.rejects(plainSession.beginPublication({ publicationId: 'b'.repeat(48), expectedMetadataRevision: 0,
				expectedProject: null, project: plain, bodies: [] }), /session is closed/u), () => plainSession.close());
		assert.deepEqual(await readdir(join(paths.libraryRoot, 'stage')), []);

		const { project, pcm } = frozenProject();
		const bodies = createSoundscaperDesktopProjectLibraryContentAddressedBodies(project);
		const body = bodies[0];
		assert.ok(body);
		assert.equal(body.byteLength, pcm.byteLength);
		const frozenSession = main.openSession(handshake);
		const publicationId = 'c'.repeat(48);
		const publication = { publicationId, expectedMetadataRevision: 0, expectedProject: null, project, bodies };
		const chunk = { publicationId, bodyIndex: 0, offset: 0, bytes: pcm };
		assert.deepEqual((await frozenSession.beginPublication(publication)).requiredBodyIndexes, [0]);
		const pcmWork = await cancelWrittenStage(context, paths.databasePath, pcm.byteLength, async () => {
			assert.deepEqual(await frozenSession.writePublicationChunk(chunk), {
				bodyIndex: 0, nextOffset: pcm.byteLength, complete: true,
			});
		}, () => frozenSession.close());
		assert.deepEqual(await readdir(join(paths.libraryRoot, 'stage')), []);
		assert.equal(main.snapshot().activePublication, false);
		using database = new DatabaseSync(paths.databasePath);
		const rows = database.prepare(`SELECT (SELECT COUNT(*) FROM project_revisions) AS revisions,
			(SELECT COUNT(*) FROM publication_journal) AS publications,
			(SELECT COUNT(*) FROM managed_bodies) AS bodies`).get();
		assert.deepEqual({ ...rows }, { revisions: 0, publications: 0, bodies: 0 });

		const successor = main.openSession(handshake);
		assert.deepEqual((await successor.beginPublication(publication)).requiredBodyIndexes, [0]);
		await successor.writePublicationChunk(chunk);
		const saved = await successor.finishPublication({ publicationId });
		assert.equal(saved.document, JSON.stringify(project));
		assert.deepEqual(await successor.readProjectBundle(project.id), saved);
		assert.equal(await successor.readProjectBundle(plain.id), null);
		assert.equal(await readFile(join(paths.projectsRoot, saved.project.metadataFile), 'utf8'), saved.document);
		assert.deepEqual(new Uint8Array(await readFile(join(paths.managedMediaRoot,
			freezeRelativeFileForSoundscaperDesktopLibraryBinding(body.bindingId)))), pcm);
		assert.deepEqual(await readdir(join(paths.libraryRoot, 'stage')), []);
		context.diagnostic(`After retirement, ${String(plainBytes)} document bytes and ${String(pcm.byteLength)} PCM bytes had completed native writes`);
		assert.deepEqual({ documentWork, pcmWork }, {
			documentWork: { hashedBytes: 0, syncs: 0 }, pcmWork: { hashedBytes: 0, syncs: 0 },
		});
	} finally { await main.close(); }
});

async function cancelWrittenStage(context: test.TestContext, probePath: string, length: number,
	start: () => Promise<void>, close: () => Promise<void>,
) {
	const probe = await open(probePath, 'r');
	const prototype = Object.getPrototypeOf(probe) as Pick<FileHandle, 'sync'> & {
		write(buffer: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesWritten: number }>;
	};
	await probe.close();
	const nativeWrite = prototype.write;
	const reached = deferred<{ handle: FileHandle; buffer: ArrayBufferLike; bytesWritten: number; before: number }>();
	const release = deferred<void>();
	const resume = () => { release.resolve(); };
	const update = context.mock.method(Hash.prototype, 'update');
	const sync = context.mock.method(prototype, 'sync');
	const held = context.mock.method(prototype, 'write', async function (this: FileHandle,
		buffer: Uint8Array, offset: number, size: number, position: number,
	) {
		const result = await nativeWrite.call(this, buffer, offset, size, position);
		if (size === length && position === 0) {
			reached.resolve({ handle: this, buffer: buffer.buffer, bytesWritten: result.bytesWritten, before: update.mock.callCount() });
			await release.promise;
		}
		return result;
	});
	context.signal.addEventListener('abort', resume, { once: true });
	const operation = start();
	try {
		const { handle, buffer, bytesWritten, before } = await Promise.race([reached.promise, operation.then(() => reached.promise)]);
		assert.equal(bytesWritten, length);
		assert.ok(handle.fd >= 0);
		let drained = false;
		const closing = close().then(() => { drained = true; });
		await waitForImmediate();
		assert.equal(drained, false);
		resume();
		await Promise.all([operation, closing]);
		assert.equal(handle.fd, -1);
		return {
			hashedBytes: update.mock.calls.slice(before).reduce((count, { arguments: [bytes] }) =>
				count + (ArrayBuffer.isView(bytes) && bytes.buffer === buffer ? bytes.byteLength : 0), 0),
			syncs: sync.mock.calls.filter(call => call.this === handle).length,
		};
	} finally {
		resume();
		context.signal.removeEventListener('abort', resume);
		held.mock.restore();
		sync.mock.restore();
		update.mock.restore();
	}
}

function frozenProject() {
	const chunkFrames = 16_384;
	const chunkBytes = 4 + chunkFrames * 4;
	const frames = 16 * chunkFrames;
	const pcm = new Uint8Array(16 * chunkBytes);
	const samples = new DataView(pcm.buffer);
	for (let offset = 0; offset < pcm.byteLength; offset += chunkBytes) {
		samples.setUint32(offset, chunkFrames, true);
		samples.setFloat32(offset + 4, offset === 0 ? -0 : offset / pcm.byteLength, true);
	}
	const sha = createHash('sha256').update(pcm).digest('hex');
	const input = createAudioSource({ id: 'input', frameCount: frames, channelCount: 1 });
	const frozen = createAudioSource({ ...input, id: 'frozen', storageKey: 'native-frozen', chunkFrames, contentSha256: sha });
	const clip = createAudioClip({ id: 'clip', sourceId: input.id, durationFrames: frames });
	const track = createAudioTrack({ id: 'track', clipIds: [clip.id], audioFreeze: {
		schemaVersion: 1, capturePosition: 'post-insert-pre-strip', derivedSourceId: frozen.id, renderStartFrame: 0,
		renderFrameCount: frames, inputDigestSha256: sha, automationDigestSha256: sha, rackDigestSha256: sha, freshnessDigestSha256: sha,
	} });
	const project = createSoundscaperProject({ id: 'frozen-stage', title: 'Saved native audio',
		sources: [input, frozen], tracks: [track], clips: [clip],
		sequences: [{ id: 'main-sequence', trackIds: [track.id] }], primarySequenceId: 'main-sequence' });
	return { project, pcm };
}

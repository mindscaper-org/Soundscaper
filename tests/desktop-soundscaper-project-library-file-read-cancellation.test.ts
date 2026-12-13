/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash, Hash } from 'node:crypto';
import { mkdtemp, open, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StatementSync, type SQLInputValue } from 'node:sqlite';
import test from 'node:test';

import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { freezeRelativeFileForSoundscaperDesktopLibraryBinding } from '../desktop/soundscaper-project-library-media-binding.ts';
import { createSoundscaperDesktopProjectLibraryContentAddressedBodies } from '../desktop/soundscaper-project-library-transfer-contract.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { deferred } from './helpers/async-test-control.ts';

test('closing a native library session discards completed document and PCM reads before processing their bytes', { timeout: 15_000 }, async context => {
	const pcm = new Uint8Array(20);
	const samples = new DataView(pcm.buffer);
	samples.setUint32(0, 4, true);
	samples.setFloat32(4, -0, true);
	samples.setFloat32(8, 0.125, true);
	const sha = createHash('sha256').update(pcm).digest('hex');
	const source = createAudioSource({ id: 'input', frameCount: 4, channelCount: 1 });
	const frozen = createAudioSource({ ...source, id: 'frozen', storageKey: 'native-frozen', chunkFrames: 4, contentSha256: sha });
	const clip = createAudioClip({ id: 'clip', sourceId: source.id, durationFrames: 4 });
	const track = createAudioTrack({ id: 'track', clipIds: [clip.id], audioFreeze: {
		schemaVersion: 1, capturePosition: 'post-insert-pre-strip', derivedSourceId: frozen.id, renderStartFrame: 0,
		renderFrameCount: 4, inputDigestSha256: sha, automationDigestSha256: sha, rackDigestSha256: sha, freshnessDigestSha256: sha,
	} });
	const project = createSoundscaperProject({ id: 'cancel-completed-reads', title: 'Saved native audio',
		metadata: { comments: '音形.wav · '.repeat(65_536) }, sources: [source, frozen], tracks: [track], clips: [clip],
		sequences: [{ id: 'main-sequence', trackIds: [track.id] }], primarySequenceId: 'main-sequence' });
	const bodies = createSoundscaperDesktopProjectLibraryContentAddressedBodies(project);
	const body = bodies[0];
	assert.ok(body);
	assert.equal(body.byteLength, pcm.byteLength);

	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-cancel-file-read-'));
	context.after(() => rm(appDataPath, { recursive: true, force: true }));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, onLeaseLost: () => undefined, testControl: null,
		owner: { product: 'soundscaper', processId: process.pid, instanceId: 'cancel-completed-reads' },
	});
	try {
		const publisher = main.openSession(handshake);
		const publicationId = 'c'.repeat(48);
		assert.deepEqual((await publisher.beginPublication({ publicationId, expectedMetadataRevision: 0,
			expectedProject: null, project, bodies })).requiredBodyIndexes, [0]);
		await publisher.writePublicationChunk({ publicationId, bodyIndex: 0, offset: 0, bytes: pcm });
		const saved = await publisher.finishPublication({ publicationId });
		assert.equal(saved.document, JSON.stringify(project));
		const { libraryRoot, managedMediaRoot } = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
		const documentPath = join(libraryRoot, 'projects', saved.project.metadataFile);
		const pcmPath = join(managedMediaRoot, freezeRelativeFileForSoundscaperDesktopLibraryBinding(body.bindingId));

		const opening = main.openSession(handshake);
		const documentWork = await cancelCompletedRead(context, documentPath, 0, saved.project.byteLength,
			() => opening.readProjectBundle(project.id), () => opening.close());
		const handingOff = main.openSession(handshake);
		const inventoryReads = await cancelAfterDocumentVerification(context,
			() => handingOff.readProjectBundle(project.id), () => handingOff.close());
		const range = {
			projectId: project.id, metadataRevision: saved.metadataRevision, projectRevision: saved.project.projectRevision,
			projectSha256: saved.project.sha256, body, offset: 4, length: 8,
		};
		const reading = main.openSession(handshake);
		const expected = pcm.slice(range.offset, range.offset + range.length);
		assert.deepEqual(await reading.readBodyChunk(range), expected);
		const pcmWork = await cancelCompletedRead(context, pcmPath, range.offset, range.length,
			() => reading.readBodyChunk(range), () => reading.close());

		const successor = main.openSession(handshake);
		assert.deepEqual(await successor.readProjectBundle(project.id), saved);
		assert.deepEqual(await successor.readBodyChunk(range), expected);
		const changedDocument = saved.document.replace('Saved native audio', 'Other native audio');
		assert.notEqual(changedDocument, saved.document);
		assert.equal(Buffer.byteLength(changedDocument), saved.project.byteLength);
		await writeFile(documentPath, changedDocument);
		await assert.rejects(successor.readProjectBundle(project.id), /failed SHA-256 snapshot verification/u);
		const changedPcm = pcm.slice();
		changedPcm[4] = 1;
		await writeFile(pcmPath, changedPcm);
		await assert.rejects(successor.readBodyChunk(range), /failed SHA-256 snapshot verification/u);
		context.diagnostic(`After retirement, ${String(saved.project.byteLength)} document bytes and ${String(range.length)} PCM bytes had completed native reads`);
		context.diagnostic(`${String(inventoryReads)} SQLite body inventory reads after retiring the verified document handoff`);
		assert.equal(inventoryReads, 0);
		assert.deepEqual({ documentWork, pcmWork }, {
			documentWork: { hashedBytes: 0, decodedBytes: 0, stats: 0 },
			pcmWork: { hashedBytes: 0, decodedBytes: 0, stats: 0 },
		});
	} finally { await main.close(); }
});

async function cancelAfterDocumentVerification(context: test.TestContext, read: () => Promise<unknown>, close: () => Promise<void>) {
	const decode = TextDecoder.prototype.decode;
	const closed = deferred<void>();
	let finishedDocument = false;
	const decoder = context.mock.method(TextDecoder.prototype, 'decode', function (this: TextDecoder, ...args: Parameters<typeof decode>) {
		const text = decode.call(this, ...args);
		if (!finishedDocument && this.fatal && args.length === 0) {
			finishedDocument = true;
			queueMicrotask(() => { void close().then(closed.resolve, closed.reject); });
		}
		return text;
	});
	const all = StatementSync.prototype.all;
	let inventoryReads = 0;
	const queries = context.mock.method(StatementSync.prototype, 'all', function (this: StatementSync, ...args: SQLInputValue[]) {
		if (this.sourceSQL.includes('FROM project_revision_bodies AS ownership')) inventoryReads += 1;
		return Reflect.apply(all, this, args) as ReturnType<typeof all>;
	});
	try {
		await assert.rejects(read(), /session is closed/u);
		assert.equal(finishedDocument, true);
		await closed.promise;
		return inventoryReads;
	} finally { decoder.mock.restore(); queries.mock.restore(); }
}

async function cancelCompletedRead(context: test.TestContext, probePath: string, position: number, length: number,
	read: () => Promise<unknown>, close: () => Promise<void>,
) {
	const probe = await open(probePath, 'r');
	const prototype = Object.getPrototypeOf(probe) as Pick<FileHandle, 'stat'> & {
		read(buffer: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesRead: number }>;
	};
	await probe.close();
	const nativeRead = prototype.read;
	const stats = context.mock.method(prototype, 'stat');
	const update = context.mock.method(Hash.prototype, 'update');
	const decode = context.mock.method(TextDecoder.prototype, 'decode');
	const reached = deferred<{ handle: FileHandle; buffer: ArrayBufferLike; bytesRead: number; before: number }>();
	const release = deferred<void>();
	const resume = () => { release.resolve(); };
	const statsFor = (handle: FileHandle) => stats.mock.calls.filter(call => call.this === handle).length;
	const held = context.mock.method(prototype, 'read', async function (this: FileHandle,
		buffer: Uint8Array, offset: number, size: number, start: number,
	) {
		const result = await nativeRead.call(this, buffer, offset, size, start);
		if (start === position && size === length) {
			reached.resolve({ handle: this, buffer: buffer.buffer, bytesRead: result.bytesRead, before: statsFor(this) });
			await release.promise;
		}
		return result;
	});
	context.signal.addEventListener('abort', resume, { once: true });
	const refused = assert.rejects(read(), /session is closed/u);
	try {
		const { handle, buffer, bytesRead, before } = await Promise.race([
			reached.promise, refused.then(() => assert.fail('Read did not reach the completed native operation')),
		]);
		assert.equal(bytesRead, length);
		assert.ok(handle.fd >= 0);
		const closing = close();
		resume();
		await Promise.all([closing, refused]);
		assert.equal(handle.fd, -1);
		const bytesFor = (calls: readonly { arguments: readonly unknown[] }[]) => calls.reduce((count, { arguments: [bytes] }) =>
			count + (ArrayBuffer.isView(bytes) && bytes.buffer === buffer ? bytes.byteLength : 0), 0);
		return { hashedBytes: bytesFor(update.mock.calls), decodedBytes: bytesFor(decode.mock.calls), stats: statsFor(handle) - before };
	} finally {
		resume();
		context.signal.removeEventListener('abort', resume);
		held.mock.restore();
		decode.mock.restore();
		update.mock.restore();
		stats.mock.restore();
	}
}

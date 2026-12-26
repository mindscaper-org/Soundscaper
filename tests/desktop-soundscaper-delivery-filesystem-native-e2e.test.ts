/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { compileNativeTestFixture } from '../scripts/lib/node-native-test-fixtures.ts';

import { acquireSoundscaperDeliveryWriterLease, releaseSoundscaperDeliveryWriterLease } from '../desktop/soundscaper-delivery-database.ts';
import {
	createSoundscaperDeliveryFilesystemProcessAuthority,
} from '../desktop/soundscaper-delivery-filesystem-process.ts';
import { DELIVERY_FILESYSTEM_HEADER_BYTES } from '../desktop/soundscaper-delivery-filesystem-frame-reader.ts';
import { SoundscaperDeliveryWrite } from '../desktop/soundscaper-delivery-root.ts';
import { SoundscaperDeliveryService } from '../desktop/soundscaper-delivery-service.ts';
import { createSoundscaperDeliveryDescriptionV1 } from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import { createSoundscaperPersistentAudioDeliveryPlanV1 } from '../src/common/editor/soundscaper-persistent-delivery-plan-v1.ts';
import { PROJECT, result } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { admission, authority, completeDelivery, deliveryDescription, sealDelivery } from './helpers/soundscaper-delivery-claim-fixture.ts';

const REPOSITORY = resolve(import.meta.dirname, '..');

test('the main-only SDF1 adapter drives the real Linux target-native helper', {
	skip: process.platform !== 'linux', timeout: 30_000,
}, async context => {
	const temporary = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-fs-adapter-'));
	try {
		const executable = join(temporary, 'soundscaper_delivery_fs');
		compileNativeTestFixture({ repositoryRoot: REPOSITORY, kind: 'delivery-filesystem', outputPath: executable });
		const recoveryRoot = await mkdtemp(join(temporary, 'recovery-output-'));
		await assertStaleWriterCannotStartNativeRecovery(executable, recoveryRoot, join(temporary, 'recovery.sqlite'));
		const outputRoot = await mkdtemp(join(temporary, 'output-'));
		await assertCancellationDuringNativeWrite(executable, outputRoot, join(temporary, 'queue.sqlite'));
		const conflictRoot = await mkdtemp(join(temporary, 'conflict-output-'));
		await assertDirectoryPublicationConflict(executable, conflictRoot, join(temporary, 'conflict.sqlite'));
		const details = await stat(outputRoot, { bigint: true });
		const volumeIdentity = `device:${details.dev.toString(16)}`;
		const root = Object.freeze({
			grantId: '10'.repeat(24), rootPath: outputRoot, volumeIdentity,
			directoryIdentity: `${volumeIdentity}:inode:${details.ino.toString(16)}`,
			authorizedAtMs: 1, revokedAtMs: null,
		});
		let writeHelperPid: number | undefined;
		const authority = createSoundscaperDeliveryFilesystemProcessAuthority({
			executablePath: executable,
			spawnProcess: ((command: string, args: readonly string[], options: unknown) => {
				const child = spawn(command, args, options as never);
				if (args.length === 0) writeHelperPid = child.pid;
				return child;
			}) as never,
		});
		const session = await authority.open({
			root,
			reference: '20'.repeat(24), finalName: 'adapter.wav', maximumBytes: 64,
			finalPrefixByteLength: 32, fence: () => undefined,
		});
		const original = new Uint8Array(64).fill(3);
		const prefix = new Uint8Array(32).fill(7);
		assert.equal(await session.write(0, original), original.byteLength);
		assert.equal(await session.patch(0, prefix), prefix.byteLength);
		const finalBytes = Buffer.concat([Buffer.from(prefix), Buffer.from(original.subarray(32))]);
		const sealed = await session.seal(finalBytes.byteLength);
		assert.equal(sealed.sha256, createHash('sha256').update(finalBytes).digest('hex'));
		const published = await session.publish('adapter.wav', '30'.repeat(24));
		assert.deepEqual(published, sealed);
		assert.deepEqual(await readFile(join(outputRoot, 'adapter.wav')), finalBytes);
		assert.deepEqual(await authority.inspectFinal(root, 'adapter.wav', () => undefined), sealed);

		const chunkBytes = 2 * 1024 * 1024;
		const chunkCount = 4;
		const payload = Uint8Array.from({ length: chunkBytes }, (_, index) => index % 251);
		const expected = Buffer.concat(Array.from({ length: chunkCount }, () => payload));
		const streamedPrefix = Buffer.alloc(32, 201);
		expected.set(streamedPrefix);
		const streamed = await SoundscaperDeliveryWrite.open(authority, root, {
			claimId: '31'.repeat(24), jobId: '32'.repeat(24), fileName: 'streamed.wav', size: expected.byteLength,
			finalPrefixByteLength: 32,
		});
		context.after(async () => { await streamed.abandon(); });
		const raw = await authority.open({
			root, reference: '33'.repeat(24), finalName: 'raw.wav', maximumBytes: chunkBytes,
			finalPrefixByteLength: 0, fence: () => undefined,
		});
		context.after(async () => { await raw.abandon(); });
		const frameCounts = { staged: 0, raw: 0 };
		let acknowledgementViews = 0;
		let source: keyof typeof frameCounts = 'staged';
		const allocate = Buffer.allocUnsafe;
		const allocations = context.mock.method(Buffer, 'allocUnsafe', (size: number) => {
			if (size === chunkBytes + DELIVERY_FILESYSTEM_HEADER_BYTES) frameCounts[source]++;
			return allocate(size);
		});
		const subarray = Buffer.prototype.subarray;
		const views = context.mock.method(Buffer.prototype, 'subarray', function (this: Buffer, start?: number, end?: number) {
			if (new Error().stack?.includes('at DeliveryFilesystemFrameReader.read')) acknowledgementViews++;
			return subarray.call(this, start, end);
		});
		try {
			for (let index = 0; index < chunkCount; index++) {
				const backing = new Uint8Array(chunkBytes + 8);
				const bytes = backing.subarray(4, 4 + chunkBytes);
				bytes.set(payload);
				const write = streamed.write(index * chunkBytes, bytes);
				backing.fill(255);
				assert.equal(await write, (index + 1) * chunkBytes);
			}
			const patch = streamed.patchFinalPrefix(streamedPrefix);
			streamedPrefix.fill(253);
			assert.equal(await patch, expected.byteLength);
			source = 'raw';
			const callerBytes = Uint8Array.from(payload);
			const rawWrite = raw.write(0, callerBytes);
			callerBytes.fill(254);
			assert.equal(await rawWrite, chunkBytes);
		} finally { allocations.mock.restore(); views.mock.restore(); }
		const streamedSeal = await streamed.finish();
		assert.equal(streamedSeal.sha256, createHash('sha256').update(expected).digest('hex'));
		await streamed.publish('34'.repeat(24), () => Promise.resolve(), () => undefined);
		assert.deepEqual(await readFile(join(outputRoot, 'streamed.wav')), expected);
		const rawSeal = await raw.seal(chunkBytes);
		assert.equal(rawSeal.sha256, createHash('sha256').update(payload).digest('hex'));
		await raw.publish('raw.wav', '35'.repeat(24));
		assert.deepEqual(new Uint8Array(await readFile(join(outputRoot, 'raw.wav'))), payload);
		assert.equal(frameCounts.raw, 1, 'direct caller bytes still need a native frame snapshot');
		assert.equal(frameCounts.staged, 0, 'detached Main stage bytes need no second full frame allocation');
		assert.equal(acknowledgementViews, 0, 'DATA and PATCH replies copy their exact payload without intermediate views');

		const tampered = await authority.open({
			root,
			reference: '40'.repeat(24), finalName: 'tampered.wav', maximumBytes: 4,
			finalPrefixByteLength: 0, fence: () => undefined,
		});
		await tampered.write(0, new Uint8Array([1, 2, 3, 4]));
		const tamperedSeal = await tampered.seal(4);
		assert.ok(writeHelperPid, 'the production helper pid is available on this Linux host');
		const descriptor = await descriptorForIdentity(writeHelperPid!, tamperedSeal);
		const attacker = await open(descriptor, 'r+');
		try { await attacker.write(new Uint8Array([9]), 0, 1, 0); }
		finally { await attacker.close(); }
		await assert.rejects(
			tampered.publish('tampered.wav', '50'.repeat(24)),
			/sealed delivery bytes changed|content|authentication/iu,
		);
		await tampered.abandon();
		await assert.rejects(readFile(join(outputRoot, 'tampered.wav')), /ENOENT/u);
	} finally {
		await rm(temporary, { recursive: true, force: true });
	}
});

async function assertDirectoryPublicationConflict(executablePath: string, outputRoot: string, databasePath: string): Promise<void> {
	const filesystem = createSoundscaperDeliveryFilesystemProcessAuthority({ executablePath });
	const service = await SoundscaperDeliveryService.start({ databasePath, filesystem, readProjectIdentity: () => PROJECT });
	try {
		const { grantId } = await service.authorizeRoot(outputRoot);
		const request = deliveryDescription(grantId);
		const current = authority(request);
		const { jobId } = await service.enqueue(request, null, admission(request));
		const bytes = Uint8Array.of(1, 2, 3, 4);
		const fileName = 'preflight.wav';
		const output = join(outputRoot, fileName);
		const first = await service.claimNext(current, jobId);
		assert.ok(first);
		await sealDelivery(service, first.claimId);
		await mkdir(output);
		await writeFile(join(output, 'notes.txt'), 'existing notes');
		const expected = result(request, bytes.byteLength, undefined, fileName);
		await assert.rejects(completeDelivery(service, first));
		assert.equal(await readFile(join(output, 'notes.txt'), 'utf8'), 'existing notes');
		assert.deepEqual(await readdir(outputRoot), [fileName]);
		const failed = service.list().entries[0];
		assert.equal(failed?.state, 'failed');
		assert.equal(failed.lastFailureCode, 'publication-conflict');
		assert.deepEqual(failed.reportHistory, [{ attempt: 1, outcome: 'failed', failureCode: 'publication-conflict', report: expected.report }]);
		using database = new DatabaseSync(databasePath);
		assert.equal(database.prepare('SELECT phase FROM delivery_publication_journal WHERE job_id = ?').get(jobId), undefined);
		const relocated = join(outputRoot, 'notes');
		await rename(output, relocated);
		service.retry(jobId);
		const second = await service.claimNext(current, jobId);
		assert.ok(second);
		await sealDelivery(service, second.claimId);
		const completed = await completeDelivery(service, second);
		assert.equal(completed.attempt, 2);
		assert.deepEqual(completed.result, expected);
		assert.deepEqual(new Uint8Array(await readFile(output)), bytes);
		assert.equal(await readFile(join(relocated, 'notes.txt'), 'utf8'), 'existing notes');
	} finally { await service.close(); }
}

async function assertStaleWriterCannotStartNativeRecovery(executablePath: string, outputRoot: string, databasePath: string): Promise<void> {
	let recoveryStarts = 0;
	const filesystem = createSoundscaperDeliveryFilesystemProcessAuthority({
		executablePath,
		spawnProcess: ((command: string, args: readonly string[], options: unknown) => {
			if (args[0] === '--recover') recoveryStarts++;
			return spawn(command, args, options as never);
		}) as never,
	});
	let now = 1_000;
	const options = { databasePath, filesystem, readProjectIdentity: () => PROJECT, now: () => now };
	const previous = await SoundscaperDeliveryService.start({ ...options, instanceId: 'native-stage-original' });
	let jobId: string;
	let expected: ReturnType<typeof authority>;
	try {
		const root = await previous.authorizeRoot(outputRoot);
		const description = deliveryDescription(root.grantId);
		expected = authority(description);
		const job = await previous.enqueue(description, null, admission(description));
		jobId = job.jobId;
		const claim = await previous.claimNext(expected, jobId);
		assert.ok(claim);
		const write = await previous.beginWrite({ claimId: claim.claimId, fileName: 'preflight.wav', size: 4 });
		const bytes = Uint8Array.of(1, 2, 3, 4);
		await previous.writeChunk({ writeId: write.writeId, offset: 0, bytes });
		await assert.rejects(previous.writeChunk({ writeId: write.writeId, offset: 0, bytes }), /lost synchronization/u);
		using database = new DatabaseSync(databasePath);
		const readStage = database.prepare('SELECT state, staging_recovery_token FROM delivery_queue WHERE job_id = ?');
		const stage = readStage.get(jobId);
		assert.equal(stage?.state, 'running');
		assert.equal(typeof stage?.staging_recovery_token, 'string');
		const expiry = database.prepare('SELECT expires_at_ms FROM delivery_writer_lease WHERE singleton = 1').get()?.expires_at_ms;
		assert.equal(typeof expiry, 'number');
		now = Number(expiry) + 1;
		const takeover = acquireSoundscaperDeliveryWriterLease(database, {
			leaseId: 'native-stage-lease-replacement', instanceId: 'native-stage-replacement', processId: process.pid, nowMs: now,
		});
		try {
			await assert.rejects(previous.cancel(jobId), /writer lease was taken over and is fenced/u);
			assert.equal(recoveryStarts, 0, 'a stale Main must not send a native recovery removal');
			assert.deepEqual(readStage.get(jobId), stage);
			assert.deepEqual(await readdir(outputRoot), []);
		} finally { assert.equal(releaseSoundscaperDeliveryWriterLease(database, takeover), true); }
	} finally { await previous.close(); }
	const current = await SoundscaperDeliveryService.start({ ...options, instanceId: 'native-stage-current' });
	try {
		assert.equal(recoveryStarts, 1, 'the current Main reconciles the recorded stage once');
		assert.equal(current.list({ currentProjectIdentity: expected.projectIdentity }).entries[0]?.state, 'queued');
		const retry = await current.claimNext(expected, jobId);
		assert.ok(retry);
		await sealDelivery(current, retry.claimId);
		assert.equal((await completeDelivery(current, retry)).state, 'completed');
		assert.deepEqual(await readFile(join(outputRoot, 'preflight.wav')), Buffer.from([1, 2, 3, 4]));
	} finally { await current.close(); }
}

async function assertCancellationDuringNativeWrite(executablePath: string, outputRoot: string, databasePath: string): Promise<void> {
	const filesystem = createSoundscaperDeliveryFilesystemProcessAuthority({ executablePath });
	const service = await SoundscaperDeliveryService.start({ databasePath, filesystem, readProjectIdentity: () => PROJECT });
	try {
		const root = await service.authorizeRoot(outputRoot);
		const description = createSoundscaperDeliveryDescriptionV1({
			label: 'Cancel while writing', projectIdentity: PROJECT, destinationGrantId: root.grantId,
			plan: createSoundscaperPersistentAudioDeliveryPlanV1({
				settings: { format: 'wav', sampleRate: 48_000 }, exportPlan: { format: 'wav', sampleRate: 48_000, range: 'project' },
			}),
		});
		const authority = { projectIdentity: PROJECT, planFingerprint: description.planFingerprint };
		const job = await service.enqueue(description, null, {
			projectIdentity: PROJECT, planFingerprints: [description.planFingerprint], saved: true, clean: true, named: true,
		});
		const claim = await service.claimNext(authority, job.jobId);
		assert.ok(claim);
		const fileName = 'cancel-during-write.wav';
		const write = await service.beginWrite({ claimId: claim.claimId, fileName, size: 4 });
		const bytes = Uint8Array.of(1, 2, 3, 4);
		// Both calls enter Main before the helper can return DATA acknowledgement.
		const [written, cancelled] = await Promise.allSettled([
			service.writeChunk({ writeId: write.writeId, offset: 0, bytes }), service.cancel(job.jobId),
		]);
		if (cancelled.status === 'rejected') throw cancelled.reason;
		assert.deepEqual(written, { status: 'fulfilled', value: { nextOffset: bytes.byteLength } });
		assert.equal(service.list().entries[0]?.state, 'cancelled');
		assert.deepEqual(await readdir(outputRoot), []);
		await assert.rejects(service.finishWrite(write.writeId), /stale or unknown/u);

		service.retry(job.jobId);
		const retry = await service.claimNext(authority, job.jobId);
		assert.ok(retry);
		const successor = await service.beginWrite({ claimId: retry.claimId, fileName, size: bytes.byteLength });
		assert.notEqual(successor.writeId, write.writeId);
		await service.writeChunk({ writeId: successor.writeId, offset: 0, bytes });
		await service.finishWrite(successor.writeId);
		const completed = await service.complete({ claimId: retry.claimId, report: result(description).report,
			currentAuthority: authority, revalidateAuthority: () => authority });
		assert.equal(completed.state, 'completed');
		assert.deepEqual(new Uint8Array(await readFile(join(outputRoot, fileName))), bytes);
	} finally { await service.close(); }
}

async function descriptorForIdentity(
	processId: number,
	expected: Readonly<{ volumeIdentity: string; fileIdentity: string }>,
): Promise<string> {
	const root = `/proc/${String(processId)}/fd`;
	for (const name of await readdir(root)) {
		const candidate = join(root, name);
		const details = await stat(candidate, { bigint: true }).catch(() => null);
		if (details && expected.volumeIdentity === `device:${details.dev.toString(16)}`
			&& expected.fileIdentity === `inode:${details.ino.toString(16)}`) return candidate;
	}
	throw new Error('The retained native staging descriptor could not be located for the tamper probe.');
}

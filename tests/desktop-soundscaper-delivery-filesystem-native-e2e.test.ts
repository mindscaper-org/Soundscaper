/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, open, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { compileNativeTestFixture } from '../scripts/lib/node-native-test-fixtures.ts';

import {
	createSoundscaperDeliveryFilesystemProcessAuthority,
} from '../desktop/soundscaper-delivery-filesystem-process.ts';
import { DELIVERY_FILESYSTEM_HEADER_BYTES } from '../desktop/soundscaper-delivery-filesystem-frame-reader.ts';
import { SoundscaperDeliveryWrite } from '../desktop/soundscaper-delivery-root.ts';
import { SoundscaperDeliveryService } from '../desktop/soundscaper-delivery-service.ts';
import { createSoundscaperDeliveryDescriptionV1 } from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import { createSoundscaperPersistentAudioDeliveryPlanV1 } from '../src/common/editor/soundscaper-persistent-delivery-plan-v1.ts';
import { PROJECT, result } from './helpers/soundscaper-delivery-adapter-fixtures.ts';

const REPOSITORY = resolve(import.meta.dirname, '..');

test('the main-only SDF1 adapter drives the real Linux target-native helper', {
	skip: process.platform !== 'linux', timeout: 30_000,
}, async context => {
	const temporary = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-fs-adapter-'));
	try {
		const executable = join(temporary, 'soundscaper_delivery_fs');
		compileNativeTestFixture({ repositoryRoot: REPOSITORY, kind: 'delivery-filesystem', outputPath: executable });
		const outputRoot = await mkdtemp(join(temporary, 'output-'));
		await assertCancellationDuringNativeWrite(executable, outputRoot, join(temporary, 'queue.sqlite'));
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
		let source: keyof typeof frameCounts = 'staged';
		const allocate = Buffer.allocUnsafe;
		const allocations = context.mock.method(Buffer, 'allocUnsafe', (size: number) => {
			if (size === chunkBytes + DELIVERY_FILESYSTEM_HEADER_BYTES) frameCounts[source]++;
			return allocate(size);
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
		} finally { allocations.mock.restore(); }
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

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { SoundscaperDeliveryFilesystemUnavailableError } from '../desktop/soundscaper-delivery-filesystem-authority.ts';
import { createSoundscaperDeliveryFilesystemProcessAuthority } from '../desktop/soundscaper-delivery-filesystem-process.ts';
import { deferred, remainsPending } from './helpers/async-test-control.ts';

test('a refused native destination joins the failed helper before returning to Delivery Queue', { timeout: 5_000 }, async context => {
	const rootPath = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-failed-helper-'));
	context.after(() => rm(rootPath, { recursive: true, force: true }));
	const existing = join(rootPath, 'existing.wav');
	const bytes = Buffer.from('real destination file');
	await writeFile(existing, bytes);
	const child = spawn(process.execPath, ['-e', REFUSE_WITH_OPEN_OUTPUT, existing], { stdio: ['pipe', 'pipe', 'pipe'] });
	const exited = once(child, 'close');
	const terminate = child.kill.bind(child);
	const signalRequested = deferred<NodeJS.Signals | number | undefined>();
	const kill = context.mock.method(child, 'kill', (signal?: NodeJS.Signals | number) => {
		signalRequested.resolve(signal);
		return true;
	});
	const authority = createSoundscaperDeliveryFilesystemProcessAuthority({
		executablePath: process.execPath, spawnProcess: () => child, requestTimeoutMs: 2_000,
	});
	const opening = authority.open({
		root: { grantId: '1'.repeat(48), rootPath, volumeIdentity: 'volume', directoryIdentity: 'directory',
			authorizedAtMs: 1, revokedAtMs: null },
		reference: '2'.repeat(48), finalName: 'master.wav', maximumBytes: 4, finalPrefixByteLength: 0, fence: () => undefined,
	});
	const refused = assert.rejects(opening, SoundscaperDeliveryFilesystemUnavailableError);
	try {
		assert.equal(await signalRequested.promise, 'SIGKILL');
		assert.equal(child.exitCode, null);
		assert.equal(child.signalCode, null);
		assert.equal(await remainsPending(refused), true, 'the refusal must wait for the real destination handle to close');
	} finally {
		kill.mock.restore();
		terminate('SIGKILL');
		await Promise.all([exited, refused]);
	}
	assert.deepEqual(await readFile(existing), bytes);
});

for (const confirmsExit of [true, false]) {
	test(confirmsExit ? 'native delivery abort waits for the helper to exit after forced termination'
		: 'native delivery abort refuses success when forced helper termination remains unconfirmed', { timeout: 8_000 }, async context => {
		const rootPath = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-abort-helper-'));
		context.after(() => rm(rootPath, { recursive: true, force: true }));
		const existing = join(rootPath, 'existing.wav');
		const bytes = Buffer.from('retained destination contents');
		await writeFile(existing, bytes);
		const child = spawn(process.execPath, ['-e', ACKNOWLEDGE_ABORT_WITH_OPEN_OUTPUT, existing], { stdio: ['pipe', 'pipe', 'pipe'] });
		const exited = once(child, 'close');
		const terminate = child.kill.bind(child);
		const signalRequested = deferred<NodeJS.Signals | number | undefined>();
		const kill = context.mock.method(child, 'kill', (signal?: NodeJS.Signals | number) => {
			signalRequested.resolve(signal);
			return true;
		});
		const authority = createSoundscaperDeliveryFilesystemProcessAuthority({
			executablePath: process.execPath, spawnProcess: () => child, requestTimeoutMs: 2_000,
		});
		let aborting: Promise<'missing' | 'removed' | 'foreign'> | undefined;
		let retirement: Promise<unknown> | undefined;
		try {
			const session = await authority.open({
				root: { grantId: '1'.repeat(48), rootPath, volumeIdentity: 'volume', directoryIdentity: 'directory',
					authorizedAtMs: 1, revokedAtMs: null },
				reference: '2'.repeat(48), finalName: 'master.wav', maximumBytes: 4, finalPrefixByteLength: 0, fence: () => undefined,
			});
			aborting = session.abort();
			const signal = await Promise.race([signalRequested.promise, aborting.then(() =>
				assert.fail('The abort did not reach forced helper termination'))]);
			assert.equal(child.exitCode, null);
			assert.equal(child.signalCode, null);
			assert.equal(await remainsPending(aborting), true, 'retirement still owns the live subprocess after sending the signal');
			assert.equal(signal, 'SIGKILL');
			const duplicateAbort = session.abort();
			const abandon = session.abandon();
			const retired = Promise.allSettled([duplicateAbort, abandon]);
			retirement = retired;
			assert.equal(await remainsPending(duplicateAbort), true, 'a repeated abort must wait for subprocess exit');
			assert.equal(await remainsPending(abandon), true, 'abandon must join subprocess retirement already underway');
			if (confirmsExit) {
				terminate('SIGKILL');
				assert.equal(await aborting, 'removed');
				assert.deepEqual(await retired, [{ status: 'fulfilled', value: 'missing' }, { status: 'fulfilled', value: undefined }]);
				assert.ok(child.signalCode || child.exitCode !== null);
			} else {
				await assert.rejects(aborting, /did not exit after forced termination/u);
				for (const result of await retired) {
					assert.equal(result.status, 'rejected');
					assert.ok(result.reason instanceof Error);
					assert.match(result.reason.message, /did not exit after forced termination/u);
				}
				assert.equal(child.exitCode, null);
				assert.equal(child.signalCode, null);
			}
		} finally {
			kill.mock.restore();
			terminate('SIGKILL');
			await Promise.allSettled([exited, aborting, retirement]);
		}
		assert.deepEqual(await readFile(existing), bytes);
	});
}

// Model a helper that has opened the approved directory's output, then refuses native staging.
const REFUSE_WITH_OPEN_OUTPUT = `
	const { openSync } = require('node:fs');
	openSync(process.argv[1], 'r');
	process.stdin.once('data', frame => {
		const payload = Buffer.from(JSON.stringify({ schemaVersion: 1, code: 'unsupported-filesystem',
			phase: 'init', retryable: false, detail: 'The filesystem cannot provide native staging.' }));
		const response = Buffer.alloc(16);
		response.write('SDF1');
		response[4] = 1;
		response[5] = 0xff;
		response.writeUInt32BE(frame.readUInt32BE(8), 8);
		response.writeUInt32BE(payload.byteLength, 12);
		process.stdout.write(Buffer.concat([response, payload]));
	});
	setInterval(() => {}, 1_000);
`;

const ACKNOWLEDGE_ABORT_WITH_OPEN_OUTPUT = `
	const { openSync } = require('node:fs');
	openSync(process.argv[1], 'r');
	let pending = Buffer.alloc(0);
	process.stdin.on('data', chunk => {
		pending = Buffer.concat([pending, chunk]);
		while (pending.length >= 16) {
			const length = pending.readUInt32BE(12);
			if (pending.length < 16 + length) return;
			const opcode = pending[5];
			const requestId = pending.readUInt32BE(8);
			const data = pending.subarray(16, 16 + length);
			pending = pending.subarray(16 + length);
			if (opcode !== 1 && opcode !== 5) throw Error('Unexpected request');
			const request = opcode === 1 ? JSON.parse(data) : null;
			const payload = Buffer.from(JSON.stringify(request ? {
				schemaVersion: 1, sessionId: request.sessionId, rootIdentity: request.expectedRootIdentity,
				stagingReference: 'fixture-native-stage', fileIdentity: { volumeIdentity: 'volume', fileIdentity: 'file' },
				maxChunkBytes: request.limits.maxChunkBytes,
			} : { schemaVersion: 1, status: 'aborted' }));
			const response = Buffer.alloc(16);
			response.write('SDF1');
			response[4] = 1;
			response[5] = opcode === 1 ? 0x81 : 0x85;
			response.writeUInt32BE(requestId, 8);
			response.writeUInt32BE(payload.byteLength, 12);
			process.stdout.write(Buffer.concat([response, payload]));
		}
	});
	setInterval(() => {}, 1_000);
`;

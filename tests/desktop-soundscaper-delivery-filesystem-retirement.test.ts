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

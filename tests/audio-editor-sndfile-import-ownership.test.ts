/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { type DesktopAudioStreamCommand } from '../desktop/desktop-audio-stream-contract.ts';
import { openDesktopSndfileImport } from '../src/common/editor/desktop-sndfile-import.ts';

const operationId = `desktop-audio-stream-${'a'.repeat(32)}`;
const file = new Blob(['RIFF\x08\0\0\0WAVE', new Uint8Array(4)]);

function bridgeFixture(overrides: Partial<Record<DesktopAudioStreamCommand['type'],
	(command: DesktopAudioStreamCommand) => unknown | Promise<unknown>>> = {}) {
	const commands: string[] = [];
	const output = new Uint8Array(24);
	const view = new DataView(output.buffer);
	view.setUint32(0, 0x5343504d);
	view.setUint32(4, 48_000, true);
	view.setUint32(8, 1, true);
	view.setBigUint64(12, 1n, true);
	view.setFloat32(20, 0.25, true);
	return { commands, async send(command: DesktopAudioStreamCommand) {
		commands.push(command.type);
		const override = overrides[command.type];
		if (override) return await override(command);
		if (command.type === 'begin-sndfile-decode') return { operationId };
		if (command.type === 'write') return { offset: command.offset + command.bytes.byteLength };
		if (command.type === 'execute') return { byteLength: output.byteLength };
		if (command.type === 'read') return output.slice(command.offset, command.offset + command.maximumBytes);
		if (command.type === 'delete') return true;
		assert.fail(`Unexpected command ${command.type}`);
	} };
}

test('cancelling while native PCM is waiting to stream releases its scratch files', async () => {
	const controller = new AbortController();
	const { commands, send } = bridgeFixture();
	const session = await openDesktopSndfileImport(file, send, controller.signal);
	assert.ok(session);
	controller.abort();
	await Promise.resolve();
	assert.equal(commands.at(-1), 'delete');
	await session.dispose();
	assert.equal(commands.filter(type => type === 'delete').length, 1);
});

test('cancelling a pending native PCM read uses the stream cancellation signal', { timeout: 500 }, async () => {
	const controller = new AbortController();
	const fixture = bridgeFixture();
	const { commands, send } = bridgeFixture({ read: command => {
		if (command.type === 'read' && command.offset > 0) return new Promise(() => controller.abort());
		return fixture.send(command);
	} });
	const session = await openDesktopSndfileImport(file, send, new AbortController().signal);
	assert.ok(session);
	await assert.rejects(session.stream({ chunkFrames: 1, signal: controller.signal,
		onChunk() { assert.fail('Cancelled PCM cannot be published.'); },
	}), { name: 'AbortError' });
	assert.equal(commands.at(-1), 'delete');
});

test('a native scratch cleanup error retains the original decode failure', async () => {
	const fault = new Error('The PCM decoder failed.');
	const cleanup = new Error('The scratch files could not be retired.');
	const { send } = bridgeFixture({ execute() { throw fault; }, delete() { throw cleanup; } });
	await assert.rejects(openDesktopSndfileImport(file, send, new AbortController().signal), error => {
		assert.ok(error instanceof AggregateError);
		assert.equal(error.cause, fault);
		assert.deepEqual(error.errors, [fault, cleanup]);
		return true;
	});
});

test('a transient native scratch deletion failure leaves disposal retryable', async () => {
	let attempts = 0;
	const busy = new Error('The scratch files are briefly in use.');
	const { send } = bridgeFixture({ delete() {
		if (++attempts === 1) throw busy;
		return true;
	} });
	const session = await openDesktopSndfileImport(file, send, new AbortController().signal);
	assert.ok(session);
	await assert.rejects(session.dispose(), error => error === busy);
	await session.dispose();
	assert.equal(attempts, 2);
});

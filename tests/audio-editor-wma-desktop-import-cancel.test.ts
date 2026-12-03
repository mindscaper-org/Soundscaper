/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { openWmaEncodeSession } from '../src/common/editor/wma/wma-codec.ts';
import { openDesktopWmaImport } from '../src/common/editor/wma/wma-desktop-import.ts';
import { writeWmaPcmHeader, WMA_PCM_HEADER_BYTES } from '../src/common/editor/wma/wma-pcm-layout.ts';

const operationId = `desktop-audio-stream-${'a'.repeat(32)}`;

async function sourceWma(): Promise<Blob> {
	const frameCount = 2048;
	const codec = await openWmaEncodeSession({ frameCount, sampleRate: 48_000, channelCount: 1, bitrateKbps: 96 },
		() => readFile(new URL('../src/common/editor/wma/wma.wasm', import.meta.url)));
	try {
		const head = codec.write(new Uint8Array(frameCount * 4), frameCount);
		const { bytes, prefixPatch } = codec.finish();
		const output = Uint8Array.from(Buffer.concat([head, bytes]));
		output.set(prefixPatch);
		return new Blob([output], { type: 'audio/x-ms-wma' });
	} finally { codec.close(); }
}

for (const stage of ['begin-wma-decode', 'execute'] as const) test(`WMA import cancels ${stage} promptly and retires its scratch once`, async () => {
	const source = await sourceWma();
	const abort = new AbortController();
	const reason = new DOMException('The selection was retired.', 'AbortError');
	const entered = Promise.withResolvers<void>();
	const held = Promise.withResolvers<unknown>();
	const cleanup = Promise.withResolvers<boolean>();
	let deleted = 0;
	const pending = openDesktopWmaImport(source, command => {
		if (command.type === stage) { entered.resolve(); return held.promise; }
		if (command.type === 'begin-wma-decode') return Promise.resolve({ operationId });
		if (command.type === 'write') return Promise.resolve({ offset: command.offset + command.bytes.byteLength });
		if (command.type === 'delete') { deleted++; return cleanup.promise; }
		return Promise.reject(new Error('Unexpected WMA command.'));
	}, () => Promise.resolve(true), abort.signal);
	try {
		await entered.promise;
		abort.abort(reason);
		const settled = await Promise.race([pending.catch((error: unknown) => error), setImmediate('pending')]);
		assert.equal(settled, reason);
	} finally {
		cleanup.resolve(true);
		held.resolve(stage === 'begin-wma-decode' ? { operationId } : { byteLength: 20 });
		await pending.catch(() => undefined);
	}
	await setImmediate();
	assert.equal(deleted, 1);
});

test('disposing desktop WMA cancels a held PCM range and disallows later iteration', async () => {
	const source = await sourceWma();
	const entered = Promise.withResolvers<void>();
	const held = Promise.withResolvers<Uint8Array>();
	let deleted = 0;
	const session = await openDesktopWmaImport(source, command => {
		if (command.type === 'begin-wma-decode') return Promise.resolve({ operationId });
		if (command.type === 'write') return Promise.resolve({ offset: command.offset + command.bytes.byteLength });
		if (command.type === 'execute') return Promise.resolve({ byteLength: WMA_PCM_HEADER_BYTES + 8 });
		if (command.type === 'delete') { deleted++; return Promise.resolve(true); }
		if (command.type === 'read' && command.offset === 0) return Promise.resolve(writeWmaPcmHeader(48_000, 1, 2));
		if (command.type === 'read') { entered.resolve(); return held.promise; }
		return Promise.reject(new Error('Unexpected WMA command.'));
	}, () => Promise.resolve(true));
	const iterator = session.samples()[Symbol.asyncIterator]();
	const pending = iterator.next();
	try {
		await entered.promise;
		session.dispose();
		const settled = await Promise.race([pending.catch((error: unknown) => error), setImmediate('pending')]);
		assert.ok(settled instanceof DOMException && settled.name === 'AbortError');
		await assert.rejects(session.samples()[Symbol.asyncIterator]().next(), /closed|in use/u);
	} finally {
		held.resolve(new Uint8Array(8));
		await pending.catch(() => undefined);
		session.dispose();
	}
	assert.equal(deleted, 1);
});

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

import { buildTracktionProjectWorker } from '../scripts/lib/tracktion-editor-build.mjs';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';

function bootWorker(code: string, ready: boolean, indexedDB?: ReturnType<typeof createInstrumentedIndexedDB>) {
	const events = new EventTarget();
	const messages: unknown[] = [];
	const commands: string[] = [];
	let nextMessage: (() => void) | undefined;
	const scope = {
		AbortController,
		URL,
		TextDecoder,
		TextEncoder,
		crypto: globalThis.crypto,
		indexedDB,
		location: { href: 'https://soundscaper.test/tracktion/tracktion-project-worker.js' },
		Module: undefined as { tracktionReady(): void; tracktionCompleted(id: number, pointer: number): void } | undefined,
		onmessage: null as ((event: { data: unknown }) => void) | null,
		addEventListener: events.addEventListener.bind(events),
		postMessage(message: unknown) {
			messages.push(message);
			nextMessage?.();
			nextMessage = undefined;
		},
		importScripts: (url: string) => {
			assert.equal(url, 'https://soundscaper.test/tracktion/edit-core.js');
			if (!ready) return;
			const module = scope.Module;
			assert.ok(module);
			const heap = new Uint8Array(512);
			let response = '';
			Object.assign(module, {
				FS: { readFile: () => Uint8Array.of(11, 12, 13) },
				HEAPU8: heap,
				_malloc: () => 1,
				_free: () => undefined,
				UTF8ToString: () => response,
				_soundscaper_submit: (id: number, pointer: number, length: number) => {
					const { kind } = JSON.parse(new TextDecoder().decode(heap.subarray(pointer, pointer + length))) as { kind: string };
					commands.push(kind);
					response = JSON.stringify({ value: kind === 'create' ? { sampleRate: 48000 }
						: kind === 'save' ? { revision: 0, itemId: null, mediaNames: [`${'b'.repeat(32)}.wav`] }
						: { ready: kind === 'prepareOutput', frame: 38, playing: false, recording: false } });
					module.tracktionCompleted(id, 1);
					return 1;
				},
			});
			module.tracktionReady();
		},
	};
	runInNewContext(code, scope);
	return { events, messages, commands, async dispatch(data: unknown) {
		const receive = scope.onmessage;
		assert.ok(receive);
		await new Promise<void>((resolve) => {
			nextMessage = resolve;
			receive({ data });
		});
	} };
}

test('the Tracktion worker reports a failed WASM fetch during startup', async (context) => {
	const directory = await mkdtemp(join(tmpdir(), 'tracktion-wasm-bootstrap-'));
	context.after(async () => { await rm(directory, { force: true, recursive: true }); });
	await buildTracktionProjectWorker(directory);
	const code = await readFile(join(directory, 'tracktion-project-worker.js'), 'utf8');
	const rejectFetch = () => Object.assign(new Event('unhandledrejection', { cancelable: true }), { reason: new TypeError('Failed to fetch') });

	const starting = bootWorker(code, false);
	assert.equal(starting.events.dispatchEvent(rejectFetch()), false);
	assert.deepEqual(structuredClone(starting.messages), [{ fatal: 'TypeError: Failed to fetch' }]);
	starting.events.dispatchEvent(rejectFetch());
	assert.equal(starting.messages.length, 1);

	const ready = bootWorker(code, true);
	assert.equal(ready.events.dispatchEvent(rejectFetch()), true);
	assert.equal(ready.messages.length, 0);
});

test('the Tracktion worker reports the initial position and prepares audio on request', async (context) => {
	const directory = await mkdtemp(join(tmpdir(), 'tracktion-wasm-transport-'));
	context.after(async () => { await rm(directory, { force: true, recursive: true }); });
	await buildTracktionProjectWorker(directory);
	const worker = bootWorker(await readFile(join(directory, 'tracktion-project-worker.js'), 'utf8'), true);
	const transport = { ready: false, frame: 38, playing: false, recording: false };
	await worker.dispatch({ id: 1, request: { kind: 'create', project: 'a'.repeat(32), sampleRate: 48000 } });
	assert.deepEqual(worker.commands, ['create', 'transportStatus']);
	assert.deepEqual(structuredClone(worker.messages), [{ id: 1, value: { sampleRate: 48000 }, transport }]);
	await worker.dispatch({ id: 2, request: { kind: 'prepareOutput' } });
	assert.deepEqual(worker.commands, ['create', 'transportStatus', 'prepareOutput']);
	assert.deepEqual(structuredClone(worker.messages[1]), { id: 2, value: { ...transport, ready: true } });
});

test('the Tracktion worker identifies an empty quota error and can retry the same Save', { timeout: 4_000 }, async (context) => {
	const directory = await mkdtemp(join(tmpdir(), 'tracktion-wasm-save-quota-'));
	context.after(async () => { await rm(directory, { force: true, recursive: true }); });
	await buildTracktionProjectWorker(directory);
	const storage = createInstrumentedIndexedDB();
	const worker = bootWorker(await readFile(join(directory, 'tracktion-project-worker.js'), 'utf8'), true, storage);
	const database = 'soundscaper-tracktion-wasm';
	await worker.dispatch({ id: 1, request: { kind: 'create', project: 'a'.repeat(32), sampleRate: 48000 } });
	const save = { kind: 'save', revision: 0 };
	storage.failNextPutForStore('projects', new DOMException('', 'QuotaExceededError'));
	await worker.dispatch({ id: 2, request: save });
	assert.deepEqual(structuredClone(worker.messages[1]), { id: 2, error: 'QuotaExceededError' });
	assert.equal(storage.recordCount(database, 'projects'), 0);
	assert.equal(storage.recordCount(database, 'generations'), 0);

	await worker.dispatch({ id: 3, request: save });
	assert.deepEqual(structuredClone(worker.messages[2]), { id: 3, value: { revision: 0, itemId: null } });
	assert.equal(storage.recordCount(database, 'projects'), 2);
	assert.equal(storage.recordCount(database, 'generations'), 1);
});

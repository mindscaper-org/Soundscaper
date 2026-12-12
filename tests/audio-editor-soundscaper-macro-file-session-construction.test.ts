/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { AudioEditorProjectStore } from '../src/common/editor/storage.js';
import { createSoundscaperMacroFileSession } from '../src/soundscaper/macro-file-session.ts';

type SessionOptions = Parameters<typeof createSoundscaperMacroFileSession>[1];

void test('a failed macro controller construction closes its real temporary project store', async context => {
	const failure = new Error('The offline audio context could not be created.');
	const created: { store?: AudioEditorProjectStore } = {};
	context.after(async () => { await created.store?.close(); });
	await assert.rejects(createSoundscaperMacroFileSession({ id: 'input-id', name: 'Voice.wav' }, {
		createController(options) {
			const store = options?.store;
			assert.ok(store);
			created.store = store;
			assert.equal(store.getStatus().state, 'memory-ephemeral');
			throw failure;
		},
		fileService: {} as SessionOptions['fileService'], savedMacros: [], signal: new AbortController().signal,
	}), error => error === failure);
	assert.ok(created.store);
	assert.equal(created.store.getStatus().state, 'closed');
});

void test('macro controller construction preserves a separate store cleanup failure', async context => {
	const failure = new Error('The offline audio context could not be created.');
	const cleanup = new Error('The temporary project store close did not finish normally.');
	await assert.rejects(createSoundscaperMacroFileSession({ id: 'input-id', name: 'Voice.wav' }, {
		createController(options) {
			const store = options?.store;
			assert.ok(store);
			const close = store.close.bind(store);
			context.mock.method(store, 'close', async () => { await close(); throw cleanup; });
			throw failure;
		},
		fileService: {} as SessionOptions['fileService'], savedMacros: [], signal: new AbortController().signal,
	}), error => {
		assert.ok(error instanceof AggregateError);
		assert.deepEqual(error.errors, [failure, cleanup]);
		assert.equal(error.cause, cleanup);
		return true;
	});
});

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { AudioEditorProjectStore } from '../src/common/editor/storage.js';
import { createSoundscaperEditorCore } from '../src/soundscaper/editor-core.ts';
import { createSoundscaperMacroFileSession } from '../src/soundscaper/macro-file-session.ts';
import { COPY, createMemoryEngine } from './helpers/audio-editor-controller-harness.js';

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

for (const fault of ['input-only', 'controller-close', 'both-close', 'cancellation'] as const) {
	void test(`opening an isolated macro input preserves its primary failure with ${fault}`, async context => {
		const failure = fault === 'cancellation' ? new DOMException('The input selection was cancelled.', 'AbortError')
			: new Error('The imported WAV could not be read.');
		const controllerError = new Error('Temporary controller teardown reported an error.');
		const storeError = new Error('Temporary store teardown reported an error.');
		const created: { store?: AudioEditorProjectStore } = {};
		const order: string[] = [];
		const controllerFails = fault !== 'input-only';
		const storeFails = fault === 'both-close';
		await assert.rejects(createSoundscaperMacroFileSession({ id: 'input-id', name: 'Voice.wav' }, {
			createController(options) {
				const store = options.store;
				assert.ok(store);
				created.store = store;
				const close = store.close.bind(store);
				const closeMock = context.mock.method(store, 'close', async () => {
					order.push('store');
					await close();
					if (storeFails) throw storeError;
				});
				const engine = createMemoryEngine() as unknown as typeof options.engine;
				const controller = createSoundscaperEditorCore({ ...options, engine });
				if (storeFails) context.after(async () => { closeMock.mock.restore(); await controller.dispose(); });
				return { ...controller, async dispose() {
					order.push('controller');
					if (!storeFails) await controller.dispose();
					if (controllerFails) throw controllerError;
				} };
			},
			fileService: {
				async withReadDescriptors() {
					order.push('read');
					throw failure;
				},
			} as unknown as SessionOptions['fileService'],
			copy: COPY, locale: 'en', savedMacros: [], signal: new AbortController().signal,
		}), error => {
			if (!controllerFails) return error === failure;
			assert.ok(error instanceof AggregateError);
			assert.deepEqual(error.errors, storeFails ? [failure, controllerError, storeError] : [failure, controllerError]);
			if (fault === 'cancellation') assert.equal(error.name, 'AbortError');
			return true;
		});
		assert.ok(created.store);
		assert.equal(created.store.getStatus().state, 'closed');
		assert.deepEqual(order, ['read', 'controller', 'store']);
	});
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { runHeadlessMacroBatch } from '../src/soundscaper/headless-macro-batch.ts';
import { deferred } from './helpers/async-test-control.ts';

void test('cancelling while headless macro output authorization is pending releases the grant before planning', async context => {
	const desktop = Object.getOwnPropertyDescriptor(globalThis, 'scapeDesktop');
	context.after(() => {
		if (desktop) Object.defineProperty(globalThis, 'scapeDesktop', desktop);
		else Reflect.deleteProperty(globalThis, 'scapeDesktop');
	});
	const awaitingDirectory = deferred<void>();
	const directory = deferred<{ id: string; files: readonly string[] }>();
	const releasedReads: string[] = [];
	const releasedDirectories: string[] = [];
	const plans: string[] = [];
	const rows: unknown[] = [];
	const finishes: unknown[] = [];
	let cancels: (() => void) | undefined;
	let pendingSubscription = false;
	Object.defineProperty(globalThis, 'scapeDesktop', { configurable: true, value: { v1: {
		chooseFiles: async () => [{
			id: 'input', name: 'Input.wav', size: 44, readProfile: 'materialized-v1', url: 'soundscaper-app://read/input',
		}],
		chooseBatchSaveDirectory() {
			awaitingDirectory.resolve();
			return directory.promise;
		},
		async planBatchSaveOutputs({ batchId }: { batchId: string }) {
			plans.push(batchId);
			return { id: batchId, files: ['Input-processed.wav'] };
		},
		releaseRead(id: string) { releasedReads.push(id); },
		releaseBatchSaveDirectory(id: string) { releasedDirectories.push(id); },
	} } });

	const run = runHeadlessMacroBatch({
		claim: async () => ({ name: 'Trim', source: 'await sound.select.all();', format: 'wav' }),
		onCancel(listener) {
			cancels = listener;
			pendingSubscription = true;
			return () => { pendingSubscription = false; };
		},
		row(row) { rows.push(row); },
		finish(result) { finishes.push(result); },
	});
	const outcome = run.then(() => null, (error: unknown) => error);
	await Promise.race([awaitingDirectory.promise, outcome.then(error => {
		throw error ?? new Error('The run ended before the destination was authorized.');
	})]);
	assert.ok(cancels);
	cancels();
	directory.resolve({ id: 'output', files: [] });
	const error = await outcome;

	assert.deepEqual(plans, []);
	assert.deepEqual(releasedReads, ['input']);
	assert.deepEqual(releasedDirectories, ['output']);
	assert.deepEqual(rows, []);
	assert.deepEqual(finishes, []);
	assert.equal(pendingSubscription, false);
	assert.ok(error instanceof DOMException);
	assert.equal(error.name, 'AbortError');
});

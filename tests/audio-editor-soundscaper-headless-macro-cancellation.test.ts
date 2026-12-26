/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createMacroBatchSaveService } from '../desktop/macro-batch-save.ts';
import { SaveTargetStore } from '../desktop/save-targets.js';
import { runHeadlessMacroBatch } from '../src/soundscaper/headless-macro-batch.ts';
import { deferred, remainsPending } from './helpers/async-test-control.ts';
import { floatWave } from './helpers/float32-wave-fixture.ts';

for (const timing of ['before startup', 'while the startup reply is pending'] as const) {
	void test(`the headless macro runner cancels ${timing}`, async () => {
		const entered = deferred<void>();
		const reply = deferred<{ name: string; source: string; format: 'wav' }>();
		let cancel: (() => void) | undefined;
		let claims = 0;
		let subscribed = false;
		const outcome = runHeadlessMacroBatch({
			claim() {
				claims += 1;
				entered.resolve();
				return reply.promise;
			},
			onCancel(listener) {
				cancel = listener;
				subscribed = true;
				if (timing === 'before startup') listener();
				return () => { subscribed = false; };
			},
			row() { assert.fail('A cancelled startup cannot report a file.'); },
			finish() { assert.fail('The entry point reports the cancellation.'); },
		}).then(() => null, (error: unknown) => error);
		try {
			if (timing === 'while the startup reply is pending') {
				await Promise.race([entered.promise, outcome.then(() => assert.fail('The startup claim was never issued.'))]);
				assert.ok(cancel);
				cancel();
			}
			assert.equal(await remainsPending(outcome), false);
			assert.equal(claims, timing === 'before startup' ? 0 : 1);
			assert.equal(subscribed, false);
		} finally {
			if (claims) reply.reject(new Error('The main process stopped before answering the claim.'));
		}
		const error = await outcome;
		assert.ok(error instanceof DOMException);
		assert.equal(error.name, 'AbortError');
	});
}

for (const cancelled of [true, false]) {
	void test(`an empty headless input picker reports its ${cancelled ? 'cancellation' : 'empty selection'}`, async context => {
		const desktop = Object.getOwnPropertyDescriptor(globalThis, 'scapeDesktop');
		context.after(() => {
			if (desktop) Object.defineProperty(globalThis, 'scapeDesktop', desktop);
			else Reflect.deleteProperty(globalThis, 'scapeDesktop');
		});
		const awaitingFiles = deferred<void>();
		const files = deferred<readonly never[]>();
		let cancel: (() => void) | undefined;
		let subscribed = false;
		Object.defineProperty(globalThis, 'scapeDesktop', { configurable: true, value: { v1: {
			chooseFiles() {
				awaitingFiles.resolve();
				return files.promise;
			},
			chooseBatchSaveDirectory() { assert.fail('an empty input selection cannot authorize output'); },
			releaseRead() { assert.fail('no input grant was created'); },
		} } });
		const operation = runHeadlessMacroBatch({
			claim: async () => ({ name: 'Trim', source: 'await sound.select.all();', format: 'wav' }),
			onCancel(listener) {
				cancel = listener;
				subscribed = true;
				return () => { subscribed = false; };
			},
			row() { assert.fail('an empty input selection cannot report a file'); },
			finish() { assert.fail('the entry point reports the rejection'); },
		});
		const rejection = assert.rejects(operation, (error: unknown) => cancelled
			? error instanceof DOMException && error.name === 'AbortError'
			: error instanceof Error && error.message === 'No input audio files were admitted.');
		await Promise.race([awaitingFiles.promise, rejection.then(() => assert.fail('the input picker must be entered'))]);
		assert.ok(cancel && subscribed);
		if (cancelled) cancel();
		files.resolve([]);
		await rejection;
		assert.equal(subscribed, false);
	});
}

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

void test('cancelling while the native macro output plan is pending retires the batch before reporting rows', async context => {
	const directory = await mkdtemp(join(tmpdir(), 'soundscaper-cancel-native-macro-plan-'));
	context.after(() => rm(directory, { recursive: true, force: true }));
	const existingName = 'Input-processed.wav';
	const existing = floatWave(48_000, 1, new Uint8Array(8));
	await writeFile(join(directory, existingName), existing);
	const owner = {};
	const targets = new SaveTargetStore();
	context.after(() => targets.dispose());
	const saves = createMacroBatchSaveService({ targets, chooseDirectory: async () => directory });
	const result = deferred<Readonly<{ id: string; files: readonly string[] }>>();
	const releaseReply = deferred<void>();
	const releasedReads: string[] = [];
	const releasedDirectories: string[] = [];
	const rows: unknown[] = [];
	const finishes: unknown[] = [];
	let cancel: (() => void) | undefined;
	let subscribed = false;
	const desktop = Object.getOwnPropertyDescriptor(globalThis, 'scapeDesktop');
	context.after(() => {
		if (desktop) Object.defineProperty(globalThis, 'scapeDesktop', desktop);
		else Reflect.deleteProperty(globalThis, 'scapeDesktop');
	});
	Object.defineProperty(globalThis, 'scapeDesktop', { configurable: true, value: { v1: {
		chooseFiles: async () => ['Input', 'Guide'].map(name => ({
			id: name, name: `${name}.wav`, size: 44, readProfile: 'materialized-v1', url: `soundscaper-app://read/${name}`,
		})),
		chooseBatchSaveDirectory: () => saves.select(owner),
		async planBatchSaveOutputs({ batchId, suggestedNames }: { batchId: string; suggestedNames: readonly string[] }) {
			const plan = await saves.plan(owner, batchId, suggestedNames);
			result.resolve(plan);
			await releaseReply.promise;
			return plan;
		},
		prepareBatchSaveTarget() { assert.fail('A cancelled plan cannot prepare an output target.'); },
		releaseRead(id: string) { releasedReads.push(id); },
		releaseBatchSaveDirectory(id: string) {
			releasedDirectories.push(id);
			assert.equal(saves.release(owner, id), true);
		},
	} } });
	const run = runHeadlessMacroBatch({
		claim: async () => ({ name: 'Trim', source: 'await sound.select.all();', format: 'wav' }),
		onCancel(listener) {
			cancel = listener;
			subscribed = true;
			return () => { subscribed = false; };
		},
		row(row) { rows.push(row); },
		finish(value) { finishes.push(value); },
	});
	const outcome = run.then(() => null, (error: unknown) => error);
	const plan = await Promise.race([result.promise, outcome.then(error => {
		throw error ?? new Error('The run ended before the native plan arrived.');
	})]);
	assert.ok(cancel);
	cancel();
	releaseReply.resolve();
	const error = await outcome;

	assert.deepEqual(plan.files, ['Input-processed-2.wav', 'Guide-processed.wav']);
	assert.deepEqual(releasedReads, ['Input', 'Guide']);
	assert.deepEqual(releasedDirectories, [plan.id]);
	assert.throws(() => saves.prepare(owner, plan.id, 0), /grant is unavailable/u);
	assert.deepEqual(await readdir(directory), [existingName]);
	assert.deepEqual(await readFile(join(directory, existingName)), Buffer.from(existing));
	assert.equal(subscribed, false);
	context.diagnostic(`${String(rows.length)} batch rows and ${String(finishes.length)} finish events after cancelling the pending plan`);
	assert.deepEqual(rows, []);
	assert.deepEqual(finishes, []);
	assert.ok(error instanceof DOMException);
	assert.equal(error.name, 'AbortError');
});

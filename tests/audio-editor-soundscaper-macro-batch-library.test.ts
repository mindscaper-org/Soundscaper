/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { createMacroBatchSaveService } from '../desktop/macro-batch-save.ts';
import { AtomicSaveManager, SaveTargetStore } from '../desktop/save-targets.js';
import { createAudioEditorFileService } from '../src/common/editor/file-service.js';
import { encodeWav } from '../src/common/editor/wav.js';
import { createDesktopMacroFileBatchBinding } from '../src/soundscaper/desktop-macro-file-batch.ts';
import { createSoundscaperEditorCore } from '../src/soundscaper/editor-core.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import type { createSoundscaperMacroFileSession } from '../src/soundscaper/macro-file-session.ts';
import { deferred, settle } from './helpers/async-test-control.ts';
import { createNodeWebAudioEngineFactory } from './helpers/node-web-audio-engine.ts';
import { allocateTestTempDirectory } from './helpers/test-temp-directory.ts';

type BindingParent = Parameters<typeof createDesktopMacroFileBatchBinding>[0];
type SessionOptions = Parameters<typeof createSoundscaperMacroFileSession>[1];
type SessionController = ReturnType<NonNullable<SessionOptions['createController']>>;
type SavedMacro = SessionOptions['savedMacros'][number];

void test('an already cancelled desktop macro batch skips the saved library snapshot', async () => {
	let libraryReads = 0;
	const parent = { actions: { macros: { library: { list() { ++libraryReads; return []; } } } } } as unknown as BindingParent;
	const fileService = { isDesktop: true } as unknown as SessionOptions['fileService'];
	const binding = createDesktopMacroFileBatchBinding(parent, { fileService });
	assert.ok(binding);
	const cancellation = new DOMException('The batch chooser was cancelled.', 'AbortError');
	await assert.rejects(binding.applyToFiles({
		macro: { kind: 'script', name: 'Batch WAV', source: 'await sound.select.all();' },
		items: [{ input: { id: 'one', name: 'Input.wav' }, target: { batchId: 'batch', index: 0, name: 'Output.wav' } }],
		format: 'wav', signal: AbortSignal.abort(cancellation),
	}), error => error === cancellation);
	assert.equal(libraryReads, 0);
	await binding.drain();
});

void test('cancelling the desktop batch retires a temporary controller during its startup read', async context => {
	const factory = createNodeWebAudioEngineFactory(context);
	const cancellation = new AbortController();
	const entered = deferred<void>();
	const release = deferred<void>();
	const parent = { actions: { macros: { library: { list: () => [] } } } } as unknown as BindingParent;
	let disposed = 0;
	let inputReads = 0;
	const fileService = { isDesktop: true, withReadDescriptors() { inputReads++; } } as unknown as SessionOptions['fileService'];
	const temporary: { store?: NonNullable<Parameters<typeof createSoundscaperEditorCore>[0]['store']> } = {};
	const options = { fileService, createController(options: Parameters<typeof createSoundscaperEditorCore>[0]) {
		const store = options.store;
		assert.ok(store);
		temporary.store = store;
		const ready = store.ready.bind(store);
		context.mock.method(store, 'ready', () => {
			entered.resolve();
			return release.promise.then(ready);
		});
		const controller = createSoundscaperEditorCore({ ...options, engineFactory: factory.createEngine });
		const dispose = controller.dispose.bind(controller);
		context.mock.method(controller, 'dispose', () => { disposed++; return dispose(); });
		return controller;
	} };
	const binding = createDesktopMacroFileBatchBinding(parent, options);
	assert.ok(binding);
	const operation = binding.applyToFiles({
		macro: { kind: 'script', name: 'Batch WAV', source: 'await sound.select.all();' },
		items: ['First.wav', 'Second.wav'].map((name, index) => ({ input: { id: String(index), name }, target: { batchId: 'batch', index, name } })),
		format: 'wav', signal: cancellation.signal,
	});
	try {
		await Promise.race([entered.promise, operation.then(() => assert.fail('The read must be held during startup.'))]);
		const reason = new DOMException('The batch was cancelled during startup.', 'AbortError');
		cancellation.abort(reason);
		await settle();
		assert.equal(disposed, 1, 'the temporary controller must retire before the held read returns');
		assert.deepEqual(await operation, [{ name: 'First.wav', status: 'cancelled', message: reason.message },
			{ name: 'Second.wav', status: 'skipped' }]);
		assert.equal(temporary.store?.getStatus().state, 'closed');
		assert.equal(inputReads, 0);
	} finally {
		release.resolve();
		await binding.drain();
	}
});

void test('a desktop macro batch keeps the saved macros it started with across every input', async () => {
	const project = createSoundscaperProject({ id: 'temporary-macro-audio',
		tracks: [{ id: 'track', type: 'audio', clipIds: ['clip'] }],
		clips: [{ id: 'clip', sourceId: 'source', durationFrames: 16 }],
		sources: [{ id: 'source', sampleRate: 48_000, frameCount: 16, channelCount: 1 }] });
	const saved = { id: 'level', name: 'Persistent gain', effects: [{ type: 'audacity-amplify', gainDb: 2 }] };
	let libraryReads = 0;
	const readings: unknown[] = [];
	const parent = { actions: { macros: { library: { list() { libraryReads += 1; return [saved]; } } } } } as unknown as BindingParent;
	const fileService = {
		isDesktop: true,
		withReadDescriptors: (_descriptors: unknown, _options: unknown, consume: (files: readonly File[]) => Promise<void>) => consume([]),
		prepareBatchSaveTarget: (_batch: string, index: number) => ({ id: String(index), name: 'Result.wav' }),
		releaseSaveTarget() {},
	} as unknown as SessionOptions['fileService'];
	const createController = () => {
		const macros = new Map<string, SavedMacro>();
		return {
			ready: Promise.resolve(), project, dispose() {}, canCloseStore: () => true,
			actions: {
				project: { importFiles() {} }, timeline: { selectTrack() {}, setSelection() {} },
				macros: {
					cancel() {}, library: { save(macro: SavedMacro) { macros.set(macro.name, macro); } },
					runScript({ source }: { source: string }) {
						assert.equal(source, "await sound.macro.runSaved('Persistent gain');");
						readings.push(macros.get('Persistent gain')?.effects[0]?.gainDb);
					},
				},
				export: { cancel() {}, start() { return { completed: true }; } },
			},
		} as unknown as SessionController;
	};
	const options = { fileService, createController };
	const binding = createDesktopMacroFileBatchBinding(parent, options);
	assert.ok(binding);
	const request = {
		macro: { kind: 'script', name: 'Batch level', source: "await sound.macro.runSaved('Persistent gain');" },
		items: ['one.wav', 'two.wav'].map((name, index) => ({ input: { id: String(index), name }, target: { batchId: 'batch', index, name } })),
		format: 'wav', signal: new AbortController().signal,
	} as const;
	const first = await binding.applyToFiles({ ...request, onProgress(rows, _total, current) {
		if (rows.length === 1 && current === null) saved.effects[0]!.gainDb = 8;
	} });
	assert.deepEqual(first.map(row => row.status), ['completed', 'completed']);
	const second = await binding.applyToFiles({ ...request, items: request.items.slice(0, 1) });
	assert.deepEqual(second.map(row => row.status), ['completed']);
	assert.deepEqual(readings, [2, 2, 8]);
	assert.equal(libraryReads, 2);
});

void test('desktop macro batch keeps its selected WAV arrangement through caller edits and failed cleanup replies', async context => {
	const directory = await allocateTestTempDirectory('soundscaper-macro-batch-receipt-');
	const owner = {};
	const targets = new SaveTargetStore({ maximumTargets: 1 });
	const saves = new AtomicSaveManager({ targets });
	const batch = createMacroBatchSaveService({ targets, chooseDirectory: () => Promise.resolve(directory) });
	const names = ['First.wav', 'Collision.wav', 'Last.wav'];
	const selection = batch.select(owner, names);
	context.after(async () => {
		try {
			const grant = await selection.catch(() => null);
			if (grant) batch.release(owner, grant.id);
		} finally {
			try { await saves.dispose(); } finally { targets.dispose(); await rm(directory, { recursive: true, force: true }); }
		}
	});
	const grant = await selection;
	assert.ok(grant);
	assert.deepEqual(grant.files, names);
	const collidingFile = Buffer.from('A different file appeared after choosing the folder.');
	await writeFile(join(directory, names[1]!), collidingFile);
	const audio = new Uint8Array(encodeWav([Float32Array.of(0.25, -0.5, 0, 0.125)], { sampleRate: 48_000, bitDepth: 24, dither: 'none' }));
	const releases: string[] = [];
	const outputIndexes: number[] = [];
	const inputNames: string[] = [];
	const receipts: unknown[] = [];
	const fileService = {
		...createAudioEditorFileService({ bridge: {
			prepareBatchSaveTarget: ({ batchId: id, index }: { batchId: string; index: number }) => {
				outputIndexes.push(index);
				return batch.prepare(owner, id, index);
			},
			beginWrite: (request: { targetId: string; size: number }) => saves.begin({ ...request, owner }),
			writeChunk: (request: { writeId: string; offset: number; bytes: Uint8Array }) => saves.writeChunk({ ...request, owner }),
			finishWrite: async (id: string) => {
				const receipt = await saves.finish(id, { owner });
				receipts.push(receipt);
				return receipt;
			},
			abortWrite: (id: string) => saves.abort(id, { owner }),
			releaseSaveTarget: (id: string) => {
				releases.push(id);
				const released = targets.release(id, { owner });
				return releases.length <= 2
					? Promise.reject(new Error('Desktop target cleanup reply was interrupted.')) : Promise.resolve(released);
			},
		} }),
		withReadDescriptors: async (inputs: readonly { name: string }[], _options: unknown, consume: (files: readonly File[]) => Promise<void>) => {
			inputNames.push(...inputs.map(({ name }) => name));
			await consume(inputs.map(({ name }) => new File([audio], name, { type: 'audio/wav' })));
		},
	};
	const project = createSoundscaperProject({ id: 'temporary-macro-receipt',
		tracks: [{ id: 'track', type: 'audio', clipIds: ['clip'] }],
		clips: [{ id: 'clip', sourceId: 'source', durationFrames: 4 }],
		sources: [{ id: 'source', sampleRate: 48_000, frameCount: 4, channelCount: 1 }] });
	const parent = { actions: { macros: { library: { list: () => [] } } } } as unknown as BindingParent;
	const createController = () => ({
		ready: Promise.resolve(), project, dispose() {}, canCloseStore: () => true,
		actions: {
			project: { importFiles() {} }, timeline: { selectTrack() {}, setSelection() {} },
			macros: { cancel() {}, library: { save() {} }, runScript() {} },
			export: { cancel() {}, start: ({ saveTarget }: { saveTarget: { id: string; name: string } }) => fileService.writeFile(saveTarget, audio) },
		},
	}) as unknown as SessionController;
	const options = { fileService, createController };
	const binding = createDesktopMacroFileBatchBinding(parent, options);
	assert.ok(binding);
	const inputs = names.map((name, index) => ({ id: String(index), name }));
	const outputs = names.map((name, index) => ({ batchId: grant.id, index, name }));
	const operation = binding.applyToFiles({
		macro: { kind: 'script', name: 'Batch WAV', source: 'await sound.select.all();' },
		items: inputs.map((input, index) => index === 0 ? { input, target: outputs[index]! } : { input, targets: [outputs[index]!] }),
		format: 'wav', signal: new AbortController().signal,
		onProgress(rows, _total, current) {
			if (rows.length === 1 && current === null) outputs[1]!.index = 2;
		},
	});
	inputs[0]!.name = 'Renamed.wav';
	outputs[0]!.index = 2;
	const rows = await operation;
	assert.deepEqual({ inputNames, outputIndexes }, { inputNames: names, outputIndexes: [0, 1, 2] });
	assert.deepEqual(await readdir(directory), [...names].sort());
	assert.deepEqual(await readFile(join(directory, names[0]!)), Buffer.from(audio));
	assert.deepEqual(await readFile(join(directory, names[1]!)), collidingFile);
	assert.deepEqual(await readFile(join(directory, names[2]!)), Buffer.from(audio));
	assert.deepEqual(receipts, [{ byteLength: audio.byteLength }, { byteLength: audio.byteLength }]);
	assert.equal(new Set(releases).size, names.length);
	assert.deepEqual(rows, [
		{ name: names[0], status: 'completed' },
		{ name: names[1], status: 'failed', message: 'Could not commit the saved file' },
		{ name: names[2], status: 'completed' },
	]);
});

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createSoundscaperDesktopProjectLibraryHandshake } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import {
	admitSoundscaperDesktopPublication,
	admitSoundscaperDesktopStorePublication,
	prepareSoundscaperDesktopStorePublication,
	rendererPublicationRequest,
} from '../src/soundscaper/desktop-project-library-publication-warning.ts';
import { validateSoundscaperDesktopBundle } from '../src/soundscaper/desktop-project-library-renderer-contract.ts';
import { connectSoundscaperDesktopProjectLibraryRenderer, type SoundscaperDesktopProjectLibraryShadowStore } from '../src/soundscaper/desktop-project-library-renderer.ts';
import { createSoundscaperDesktopProjectStoreAdapter } from '../src/soundscaper/desktop-project-library-store-adapter.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { SOUNDSCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/soundscaper/editor-project-runtime-profile.ts';
import { createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { deferred } from './helpers/async-test-control.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { soundscaperBridge } from './helpers/soundscaper-desktop-library-bridge.ts';

const project = createSoundscaperProject({ id: 'document-warning', title: 'Project' });
const threshold = 256 * 1024 ** 2;

test('desktop document approval admits exact bytes above the former cap', async () => {
	const request = rendererPublicationRequest(PROFILE, { project });
	let prompts = 0;
	await admitSoundscaperDesktopPublication({ ...request, documentByteLength: threshold + 1,
		confirmFileSizeWarning: async (warning) => {
			prompts += 1;
			assert.deepEqual(warning, { label: 'Project document', byteLength: threshold + 1, thresholdBytes: threshold });
			return true;
		} });
	assert.equal(prompts, 1);
	await assert.rejects(admitSoundscaperDesktopPublication({ ...request, documentByteLength: threshold + 1 }),
		(error: unknown) => (error as { code?: string }).code === 'FILE_SIZE_WARNING');
});

test('desktop document cancellation and stale approval prevent publication admission', async () => {
	const request = rendererPublicationRequest(PROFILE, { project });
	await assert.rejects(admitSoundscaperDesktopPublication({ ...request, documentByteLength: threshold + 1,
		confirmFileSizeWarning: async () => false }), { name: 'AbortError' });
	let current = true;
	await assert.rejects(admitSoundscaperDesktopPublication({ ...request, documentByteLength: threshold + 1,
		assertCurrent: () => { if (!current) throw new Error('Stale project'); },
		confirmFileSizeWarning: async () => { current = false; return true; } }), /Stale project/);
});

test('desktop publication requests keep warning options closed and snapshot caller data', () => {
	const signal = new AbortController().signal;
	const confirmFileSizeWarning = async () => true;
	const request = rendererPublicationRequest(PROFILE, { project, signal, confirmFileSizeWarning });
	assert.equal(request.signal, signal);
	assert.equal(request.confirmFileSizeWarning, confirmFileSizeWarning);
	assert.equal(request.documentByteLength, new TextEncoder().encode(request.document).byteLength);
	assert.throws(() => rendererPublicationRequest(PROFILE, { project, approved: true }), /unsupported/);
	assert.throws(() => rendererPublicationRequest(PROFILE, { project, confirmFileSizeWarning: true }), /function/);
	assert.throws(() => rendererPublicationRequest(PROFILE, { project, assertCurrent: true }), /function/);
});

test('ordinary desktop saves carry one detached snapshot across asynchronous admission', async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-library-save-snapshot-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'snapshot-admission' },
		onLeaseLost: () => undefined, testControl: null,
	}).catch(async (error: unknown) => { await rm(appDataPath, { recursive: true, force: true }); throw error; });
	const session = main.openSession(handshake);
	const prior = Object.getOwnPropertyDescriptor(globalThis, 'soundscaperProjectLibraryDesktop');
	const store = createSoundscaperProjectStore({ indexedDB: createInstrumentedIndexedDB(), preferOpfs: false,
		storageManager: { estimate: async () => ({ usage: 0, quota: 1024 ** 3 }) } as unknown as StorageManager,
	});
	context.after(async () => {
		if (prior) Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', prior);
		else Reflect.deleteProperty(globalThis, 'soundscaperProjectLibraryDesktop');
		try { await store.close(); }
		finally { try { await main.close(); } finally { await rm(appDataPath, { recursive: true, force: true }); } }
	});
	let begins = 0;
	let reads = 0;
	Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', {
		configurable: true, enumerable: true, value: Object.freeze({ v1: Object.freeze({
			...soundscaperBridge(main, session, handshake, {}),
			beginPublication(request: unknown) { begins += 1; return session.beginPublication(request); },
			readProjectBundle(request: unknown) { reads += 1; return session.readProjectBundle(request); },
		}) }),
	});
	await store.ready();
	const renderer = await connectSoundscaperDesktopProjectLibraryRenderer(PROFILE,
		{ store: store as unknown as SoundscaperDesktopProjectLibraryShadowStore });
	assert.ok(renderer);
	const adapter = createSoundscaperDesktopProjectStoreAdapter(PROFILE, { localStore: store, desktopProjectLibrary: renderer });
	const saved = createSoundscaperProject({ id: 'plain-save-snapshot', title: 'Saved', metadata: { comments: 'αβγδ'.repeat(262_144) } });
	assert.deepEqual(await adapter.createScapeProjectIfAbsent(saved), saved);
	const catalog = await session.listProjects();
	const documentBytes = Buffer.byteLength(JSON.stringify(saved));
	const clone = context.mock.method(globalThis, 'structuredClone');
	const encode = context.mock.method(TextEncoder.prototype, 'encode');
	const stringify = context.mock.method(JSON, 'stringify');
	const canonicalizationsBeforeQueue: number[] = [];
	begins = 0;
	reads = 0;
	for (let index = 0; index < 6; index += 1) {
		stringify.mock.resetCalls();
		const result = await adapter.saveProject(saved, { admitProjectPublication(bytes: number) {
			assert.equal(bytes, 2 * documentBytes);
			canonicalizationsBeforeQueue.push(stringify.mock.calls.filter(({ arguments: [value] }) => value !== null
				&& typeof value === 'object' && Object.getPrototypeOf(value) === null && 'id' in value && value.id === saved.id).length);
		} });
		assert.deepEqual(result, saved);
	}
	assert.deepEqual(canonicalizationsBeforeQueue, [1, 1, 1, 1, 1, 1]);
	assert.equal(clone.mock.calls.filter(({ arguments: [value] }) => value !== null && typeof value === 'object'
		&& 'id' in value && value.id === saved.id).length, 6);
	assert.equal(encode.mock.calls.filter(({ result }) => result instanceof Uint8Array && result.byteLength >= documentBytes).length, 6);
	assert.deepEqual({ begins, reads }, { begins: 0, reads: 0 });

	const cancelled = new DOMException('Save cancelled before snapshot', 'AbortError');
	const superseded = new Error('Save superseded before snapshot');
	const retiredSnapshots = [];
	for (const { reason, ...authority } of [{ reason: cancelled, signal: AbortSignal.abort(cancelled) },
		{ reason: superseded, assertCurrent() { throw superseded; } }]) {
		clone.mock.resetCalls();
		encode.mock.resetCalls();
		await assert.rejects(adapter.saveProject(saved, { ...authority,
			admitProjectPublication() { assert.fail('A retired Save cannot request capacity admission.'); },
		}), (error: unknown) => error === reason);
		retiredSnapshots.push({ documentClones: clone.mock.calls.length, largeEncodings: encode.mock.calls.filter(({ result }) =>
			result instanceof Uint8Array && result.byteLength >= documentBytes).length });
	}
	assert.deepEqual(retiredSnapshots, [{ documentClones: 0, largeEncodings: 0 }, { documentClones: 0, largeEncodings: 0 }]);
	assert.deepEqual({ begins, reads }, { begins: 0, reads: 0 });

	const caller = { ...saved };
	const entered = deferred<void>(), release = deferred<void>();
	const saving = adapter.saveProject(caller, { admitProjectPublication() { entered.resolve(); return release.promise; } });
	try {
		assert.equal(await Promise.race([entered.promise.then(() => true), saving.then(() => false)]), true);
		caller.title = 'Changed by caller while storage confirmation is pending';
	} finally { release.resolve(); }
	assert.deepEqual(await saving, saved);
	assert.deepEqual(await session.listProjects(), catalog);
	assert.equal((await session.readProjectBundle(saved.id))?.document, JSON.stringify(saved));
});

test('a prepared desktop publication can be queued once by its exact store and authority', async () => {
	const store = { backend: 'memory', ready: async () => undefined, estimateStorage: async () => ({}) };
	const token = await prepareSoundscaperDesktopStorePublication(store, PROFILE, project);
	assert.throws(() => rendererPublicationRequest(PROFILE, { project: token }, { ...store }), /changed its store/u);
	assert.throws(() => rendererPublicationRequest(PROFILE, { project: token, assertCurrent() {} }, store), /admission options/u);
	const request = rendererPublicationRequest(PROFILE, { project: token }, store);
	assert.deepEqual(request.project, project);
	assert.notEqual(request.project, project);
	assert.throws(() => rendererPublicationRequest(PROFILE, { project: token }, store));
});

test('store publication approval is scoped to the exact measured project and retains cancellation', async () => {
	const store = { backend: 'memory', maximumProjectDocumentBytes: 1,
		ready: async () => undefined, estimateStorage: async () => ({}) };
	let prompts = 0;
	const options = await admitSoundscaperDesktopStorePublication(store, PROFILE, project,
		{ confirmFileSizeWarning: async () => { prompts += 1; return true; } });
	const request = rendererPublicationRequest(PROFILE, { project, ...options });
	assert.equal(await options.confirmFileSizeWarning?.({ label: 'Project document',
		byteLength: request.documentByteLength, thresholdBytes: threshold }), true);
	assert.equal(await options.confirmFileSizeWarning?.({ label: 'Project document',
		byteLength: request.documentByteLength + 1, thresholdBytes: threshold }), false);
	assert.equal(await options.confirmFileSizeWarning?.({ label: 'Another file',
		byteLength: request.documentByteLength, thresholdBytes: threshold }), false);
	assert.equal(prompts, 1);
	assert.throws(() => rendererPublicationRequest(PROFILE, { project: { ...project, title: 'Projecx' }, ...options }),
		/exact store publication approval/, 'an equal-length changed document cannot reuse this operation approval');
	const automatic = await admitSoundscaperDesktopStorePublication(store, PROFILE, project);
	assert.equal(await automatic.confirmFileSizeWarning?.({ label: 'Project document',
		byteLength: request.documentByteLength, thresholdBytes: threshold }), true);
	await assert.rejects(admitSoundscaperDesktopStorePublication(store, PROFILE,
		{ ...project, title: 'A larger document' }), /confirmation is required/);
	const abort = new AbortController();
	const canceled = await admitSoundscaperDesktopStorePublication(store, PROFILE, project, { signal: abort.signal });
	abort.abort();
	await assert.rejects(admitSoundscaperDesktopPublication({ ...request, ...canceled, signal: canceled.signal ?? undefined }), { name: 'AbortError' });
});

test('approved large desktop document metadata still requires exact bytes and digest', () => {
	const digest = 'a'.repeat(64);
	assert.throws(() => validateSoundscaperDesktopBundle(PROFILE, {
		metadataRevision: 1,
		project: { id: 'documentwarning', projectId: project.id, name: project.title,
			metadataFile: `documentwarning/0-${digest}.json`, preferredProduct: 'soundscaper',
			updatedAtMs: 0, schemaFamily: 'soundscaper', schemaVersion: 1, projectRevision: 0,
			byteLength: threshold + 1, sha256: digest },
		document: '{}', bodies: [],
	}, String(project.id)), /changed bytes or digest/);
});

test('desktop reads reject impossible UTF-8 lengths without allocating the document encoding', context => {
	const digest = 'a'.repeat(64);
	const document = JSON.stringify(project);
	const encode = context.mock.method(TextEncoder.prototype, 'encode', TextEncoder.prototype.encode);
	for (const byteLength of [document.length - 1, document.length * 3 + 1]) {
		assert.throws(() => validateSoundscaperDesktopBundle(PROFILE, {
			metadataRevision: 1,
			project: { id: 'documentwarning', projectId: project.id, name: project.title,
				metadataFile: `documentwarning/0-${digest}.json`, preferredProduct: 'soundscaper',
				updatedAtMs: 0, schemaFamily: 'soundscaper', schemaVersion: 1, projectRevision: 0, byteLength, sha256: digest },
			document, bodies: [],
		}, String(project.id)), /changed bytes or digest/);
	}
	assert.equal(encode.mock.calls.filter(({ arguments: [value] }) => value === document).length, 0);
});

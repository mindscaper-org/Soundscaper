/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createSoundscaperDesktopProjectLibraryHandshake } from '../desktop/soundscaper-project-library-contract.ts';
import { validateSoundscaperDesktopProjectLibraryDuplicateRequest } from '../desktop/soundscaper-project-library-lifecycle-contract.ts';
import { registerSoundscaperDesktopProjectLibraryMainIpc, SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS as CHANNELS } from
	'../desktop/soundscaper-project-library-main-ipc.ts';
import { createSoundscaperDesktopProjectLibraryMainPreloadBridge } from '../desktop/soundscaper-project-library-main-preload.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { ProjectDuplicationIndeterminateError } from '../src/common/editor/storage/project-duplication.ts';
import {
	connectSoundscaperDesktopProjectLibraryRenderer, type SoundscaperDesktopProjectLibraryShadowStore,
} from '../src/soundscaper/desktop-project-library-renderer.ts';
import { createSoundscaperDesktopProjectStoreAdapter } from '../src/soundscaper/desktop-project-library-store-adapter.ts';
import { SOUNDSCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/soundscaper/editor-project-runtime-profile.ts';
import { createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { LOST_REPLY } from './helpers/soundscaper-desktop-library-bridge.ts';

void test('lost Duplicate replies reconcile only the requesting native session’s publication', async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-duplicate-receipt-'));
	let failAfterNativeCommit = false;
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake: createSoundscaperDesktopProjectLibraryHandshake(),
		owner: { product: 'soundscaper', processId: process.pid, instanceId: 'duplicate-receipt' },
		onLeaseLost: () => undefined,
		testControl: { leaseTtlMs: 5_000, renewIntervalMs: 100, checkpoint: (phase: string) => {
			if (phase !== 'committed' || !failAfterNativeCommit) return;
			failAfterNativeCommit = false;
			throw LOST_REPLY;
		} },
	});
	const handlers = new Map<string, (event: unknown, value: unknown) => unknown>();
	const registration = registerSoundscaperDesktopProjectLibraryMainIpc({
		main, ownerFor: (event: unknown) => event,
		handle: (channel: string, handler: (event: unknown, value: unknown) => unknown) => handlers.set(channel, handler),
		removeHandler: (channel: string) => handlers.delete(channel),
	});
	const store = createSoundscaperProjectStore({ indexedDB: createInstrumentedIndexedDB(), preferOpfs: false,
		storageManager: { estimate: async () => ({ usage: 0, quota: 1024 ** 3 }) } as unknown as StorageManager,
	});
	const owner = {}, competitor = {};
	let lostReplyOwner: object | undefined;
	let lostReplyRequest: unknown;
	const invoke = async (event: object, channel: string, value: unknown) => {
		const handler = handlers.get(channel);
		assert.ok(handler);
		if (channel !== CHANNELS.duplicateProject || event !== owner || lostReplyOwner === undefined) return handler(event, value);
		const actualOwner = lostReplyOwner;
		lostReplyOwner = undefined;
		lostReplyRequest = value;
		await handler(actualOwner, value);
		throw LOST_REPLY;
	};
	const preload = createSoundscaperDesktopProjectLibraryMainPreloadBridge({
		invoke: (channel: string, value: unknown) => invoke(owner, channel, value),
	});
	const otherPreload = createSoundscaperDesktopProjectLibraryMainPreloadBridge({
		invoke: (channel: string, value: unknown) => invoke(competitor, channel, value),
	});
	const prior = Object.getOwnPropertyDescriptor(globalThis, 'soundscaperProjectLibraryDesktop');
	try {
		Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', {
			configurable: true, enumerable: true, value: Object.freeze({ v1: preload }),
		});
		await Promise.all([store.ready(), otherPreload.connect()]);
		const renderer = await connectSoundscaperDesktopProjectLibraryRenderer(PROFILE,
			{ store: store as unknown as SoundscaperDesktopProjectLibraryShadowStore });
		assert.ok(renderer);
		const adapter = createSoundscaperDesktopProjectStoreAdapter(PROFILE,
			{ localStore: store, desktopProjectLibrary: renderer });
		const source = createSoundscaperProject({ id: 'duplicate-receipt-source', title: 'Source' });
		assert.deepEqual(await adapter.createScapeProjectIfAbsent(source), source);
		await context.test('a reply lost after native publication recovers its own copy', async () => {
			const options = { id: 'own-duplicate-copy', title: 'Own copy' };
			lostReplyOwner = owner;
			const copy = await adapter.duplicateProject(source.id, options);
			assert.equal(copy.id, options.id);
			assert.equal(copy.title, options.title);
			assert.deepEqual(await store.loadProject(copy.id), copy);
			const request = validateSoundscaperDesktopProjectLibraryDuplicateRequest(lostReplyRequest);
			const read = { projectId: copy.id, duplicateOperationId: request.duplicateOperationId };
			const bundle = await preload.readProjectBundle(read);
			assert.ok(bundle);
			assert.deepEqual(JSON.parse(bundle.document), copy);
			await assert.rejects(otherPreload.readProjectBundle(read), /no receipt for this operation/u);
			await assert.rejects(preload.readProjectBundle({ ...read, duplicateOperationId: '../invalid' }), /operation id is invalid/u);
		});
		await context.test('an identical copy from the other session cannot be reconciled', async () => {
			const options = { id: 'other-duplicate-copy', title: 'Competing copy' };
			lostReplyOwner = competitor;
			await assert.rejects(adapter.duplicateProject(source.id, options),
				(error: unknown) => error instanceof ProjectDuplicationIndeterminateError && error.projectId === options.id);
			assert.equal(await store.loadProject(options.id), null);
			const nativeCopy = await otherPreload.readProjectBundle(options.id);
			assert.ok(nativeCopy);
			const project = JSON.parse(nativeCopy.document) as { readonly title: string };
			assert.equal(project.title, options.title);
		});
		await context.test('a native failure immediately after commit still recovers its own copy', async () => {
			const options = { id: 'committed-duplicate-copy', title: 'Committed copy' };
			failAfterNativeCommit = true;
			const copy = await adapter.duplicateProject(source.id, options);
			assert.equal(failAfterNativeCommit, false);
			assert.equal(copy.id, options.id);
			assert.deepEqual(await store.loadProject(copy.id), copy);
		});
	} finally {
		if (prior) Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', prior);
		else Reflect.deleteProperty(globalThis, 'soundscaperProjectLibraryDesktop');
		await store.close();
		await registration.dispose();
		await main.close();
		await rm(appDataPath, { recursive: true, force: true });
	}
});

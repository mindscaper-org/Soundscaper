/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createSoundscaperDesktopProjectLibraryHandshake } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import {
	connectSoundscaperDesktopProjectLibraryRenderer, type SoundscaperDesktopProjectLibraryShadowStore,
} from '../src/soundscaper/desktop-project-library-renderer.ts';
import { createSoundscaperDesktopProjectStoreAdapter } from '../src/soundscaper/desktop-project-library-store-adapter.ts';
import { SOUNDSCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/soundscaper/editor-project-runtime-profile.ts';
import { createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { deferred } from './helpers/async-test-control.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { soundscaperBridge } from './helpers/soundscaper-desktop-library-bridge.ts';

test('both native conditional Saves carry one detached predecessor through asynchronous admission', async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-conditional-preimage-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, onLeaseLost: () => undefined, testControl: null,
		owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-conditional-preimage' },
	}).catch(async (error: unknown) => { await rm(appDataPath, { recursive: true, force: true }); throw error; });
	context.after(async () => { try { await main.close(); } finally { await rm(appDataPath, { recursive: true, force: true }); } });
	const session = main.openSession(handshake);
	const previous = Object.getOwnPropertyDescriptor(globalThis, 'soundscaperProjectLibraryDesktop');
	context.after(() => {
		if (previous) Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', previous);
		else Reflect.deleteProperty(globalThis, 'soundscaperProjectLibraryDesktop');
	});
	Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', {
		configurable: true, enumerable: true, value: Object.freeze({ v1: soundscaperBridge(main, session, handshake, {}) }),
	});
	const store = createSoundscaperProjectStore({ indexedDB: createInstrumentedIndexedDB(), preferOpfs: false,
		storageManager: { estimate: async () => ({ usage: 0, quota: 1024 ** 3 }) } as unknown as StorageManager });
	context.after(() => store.close());
	await store.ready();
	const renderer = await connectSoundscaperDesktopProjectLibraryRenderer(PROFILE,
		{ store: store as unknown as SoundscaperDesktopProjectLibraryShadowStore });
	assert.ok(renderer);
	const adapter = createSoundscaperDesktopProjectStoreAdapter(PROFILE, { localStore: store, desktopProjectLibrary: renderer });
	const predecessorCopies: number[] = [];
	for (const fenced of [false, true]) {
		const predecessor = createSoundscaperProject({ id: `native-preimage-${String(fenced)}`, title: 'Saved programme',
			metadata: { comments: '波形🎧'.repeat(65_536) } });
		assert.deepEqual(await adapter.createScapeProjectIfAbsent(predecessor), predecessor);
		const predecessorBytes = Buffer.byteLength(JSON.stringify(predecessor));
		const updated = { ...predecessor, title: 'Edited programme', revision: 1 };
		const expected = structuredClone(predecessor);
		const token = await adapter.claimProjectWriteFence(predecessor.id);
		const entered = deferred<void>();
		const release = deferred<void>();
		const tracked = new WeakSet<object>([expected]);
		let copies = 0;
		const clone = globalThis.structuredClone;
		const observe = context.mock.method(globalThis, 'structuredClone', <Value>(value: Value, options?: StructuredSerializeOptions): Value => {
			const copied = clone(value, options);
			if (value !== null && typeof value === 'object' && tracked.has(value)
				&& copied !== null && typeof copied === 'object') { copies++; tracked.add(copied); }
			return copied;
		});
		const options = { admitProjectPublication: () => { entered.resolve(); return release.promise; } };
		const save = fenced ? adapter.saveProjectIfCurrentWithWriteFence(expected, updated, token, options)
			: adapter.saveProjectIfCurrent(expected, updated, options);
		try {
			try {
				assert.equal(await Promise.race([entered.promise.then(() => true), save.then(() => false)]), true);
				Object.assign(expected.metadata, { comments: '音形🎧'.repeat(65_536) });
			} finally { release.resolve(); }
			assert.deepEqual(await save, updated);
		} finally { observe.mock.restore(); }
		const wrongExpected = { ...updated, metadata: { ...updated.metadata, comments: expected.metadata.comments } };
		assert.equal(Buffer.byteLength(JSON.stringify(wrongExpected)), Buffer.byteLength(JSON.stringify(updated)));
		const successor = { ...updated, title: 'Revision that must be refused', revision: 2 };
		const refused = fenced ? adapter.saveProjectIfCurrentWithWriteFence(wrongExpected, successor, token)
			: adapter.saveProjectIfCurrent(wrongExpected, successor);
		assert.equal(await refused, null);
		assert.equal((await session.readProjectBundle(predecessor.id))?.document, JSON.stringify(updated));
		assert.deepEqual(await store.loadProject(predecessor.id), updated);
		predecessorCopies.push(copies);
		context.diagnostic(`${fenced ? 'Fenced' : 'Unfenced'} Save captured its ${String(predecessorBytes)}-byte predecessor ${String(copies)} time`);
	}
	assert.deepEqual(predecessorCopies, [1, 1]);
});

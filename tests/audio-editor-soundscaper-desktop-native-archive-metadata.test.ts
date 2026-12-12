/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { unzipSync } from 'fflate';
import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS as CHANNELS } from '../desktop/soundscaper-project-library-main-channels.ts';
import { registerSoundscaperDesktopProjectLibraryMainIpc } from '../desktop/soundscaper-project-library-main-ipc.ts';
import { createSoundscaperDesktopProjectLibraryMainPreloadBridge } from '../desktop/soundscaper-project-library-main-preload.ts';
import { connectSoundscaperDesktopProjectLibraryRenderer, type SoundscaperDesktopProjectLibraryShadowStore } from '../src/soundscaper/desktop-project-library-renderer.ts';
import { createSoundscaperDesktopProjectStoreAdapter } from '../src/soundscaper/desktop-project-library-store-adapter.ts';
import { SOUNDSCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/soundscaper/editor-project-runtime-profile.ts';
import { createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';

void test('desktop Scape export verifies its native state at preflight and transfers its BLOB once', async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-scape-native-state-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const store = createSoundscaperProjectStore({ indexedDB: createInstrumentedIndexedDB(), preferOpfs: false,
		storageManager: { estimate: async () => ({ usage: 0, quota: 1024 ** 3 }),
			persisted: async () => true, persist: async () => true } as unknown as StorageManager,
	});
	const previous = Object.getOwnPropertyDescriptor(globalThis, 'soundscaperProjectLibraryDesktop');
	const resources: {
		main?: SoundscaperDesktopProjectLibraryMain;
		registration?: ReturnType<typeof registerSoundscaperDesktopProjectLibraryMainIpc>;
	} = {};
	context.after(async () => {
		if (previous) Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', previous);
		else Reflect.deleteProperty(globalThis, 'soundscaperProjectLibraryDesktop');
		try { await store.close(); }
		finally {
			try { await resources.registration?.dispose(); }
			finally {
				try { await resources.main?.close(); }
				finally { await rm(appDataPath, { recursive: true, force: true }); }
			}
		}
	});
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-state-scape' },
		onLeaseLost: () => undefined, testControl: null,
	});
	resources.main = main;
	const bytes = randomBytes(1024 ** 2);
	const stateBody = main.persistNativePluginState(bytes);
	const foreign = main.persistNativePluginState(Uint8Array.of(5, 6, 7));
	const project = createSoundscaperProject({ id: 'native-state-archive', title: 'State archive',
		nativePluginStates: [{ instanceId: 'archive-plugin', format: 'clap', stablePluginId: 'test.archive',
			binarySha256: 'a'.repeat(64), enabled: true, bypassed: false, continuity: 'live', latencySamples: 0, stateBody }],
	});
	const handlers = new Map<string, (event: unknown, value?: unknown) => unknown>();
	resources.registration = registerSoundscaperDesktopProjectLibraryMainIpc({
		main, ownerFor: (event: unknown) => event,
		handle: (channel: string, handler: (event: unknown, value?: unknown) => unknown) => { handlers.set(channel, handler); },
		removeHandler: (channel: string) => { handlers.delete(channel); },
	});
	const wireBodies: number[] = [];
	const stateReads: string[] = [];
	let beforeRead: (() => void) | undefined;
	let replaceMetadata = false;
	await store.ready();
	const connect = async (owner: object, variant: 'current' | 'legacy' | 'foreign-metadata' = 'current') => {
		const preload = createSoundscaperDesktopProjectLibraryMainPreloadBridge({
			async invoke(channel: string, value: unknown) {
				if (channel === CHANNELS.readNativePluginState || channel === CHANNELS.readNativePluginStateMetadata) stateReads.push(channel);
				if (channel === CHANNELS.readNativePluginState) beforeRead?.();
				const result = await handlers.get(channel)!(owner, structuredClone(value));
				if (channel === CHANNELS.readNativePluginState && result !== null) {
					wireBodies.push((result as { bytes: Uint8Array }).bytes.byteLength);
				}
				return structuredClone(replaceMetadata && channel === CHANNELS.readNativePluginStateMetadata ? foreign : result);
			},
		});
		const bridge = { ...preload };
		if (variant === 'legacy') Reflect.deleteProperty(bridge, 'readNativePluginStateMetadata');
		if (variant === 'foreign-metadata') bridge.readNativePluginStateMetadata = async () => foreign;
		Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', { configurable: true, enumerable: true,
			value: Object.freeze({ v1: Object.freeze(bridge) }) });
		const renderer = await connectSoundscaperDesktopProjectLibraryRenderer(PROFILE,
			{ store: store as unknown as SoundscaperDesktopProjectLibraryShadowStore });
		assert.ok(renderer);
		return createSoundscaperDesktopProjectStoreAdapter(PROFILE, { localStore: store, desktopProjectLibrary: renderer });
	};
	const owner = {};
	const adapter = await connect(owner);
	const runtime = createSoundscaperScapeNativeRuntime();
	const archive = await runtime.exportScapeProject(project, adapter);
	assert.ok(archive.blob);
	assert.deepEqual(wireBodies.splice(0), [bytes.byteLength]);
	assert.deepEqual(stateReads.splice(0), [CHANNELS.readNativePluginStateMetadata, CHANNELS.readNativePluginState]);
	const entry = `native-plugin-state/${stateBody.sha256}.bin`;
	assert.deepEqual(unzipSync(new Uint8Array(await archive.blob.arrayBuffer()))[entry], Uint8Array.from(bytes));

	const readMetadata = handlers.get(CHANNELS.readNativePluginStateMetadata)!;
	assert.throws(() => readMetadata({}, stateBody.bodyId), /handshake/u);
	assert.throws(() => readMetadata(owner, { bodyId: stateBody.bodyId }), /body ID/u);
	assert.throws(() => readMetadata(owner, `${stateBody.bodyId}0`), /body SHA-256/u);
	assert.deepEqual(readMetadata(owner, stateBody.bodyId), stateBody);
	assert.equal(await adapter.getNativePluginStateBodyMetadata(`native-plugin-state:${'b'.repeat(64)}`), null);
	replaceMetadata = true;
	try { await assert.rejects(adapter.getNativePluginStateBodyMetadata(stateBody.bodyId), /descriptor identity changed/u); }
	finally { replaceMetadata = false; }
	assert.deepEqual(stateReads.splice(0), [CHANNELS.readNativePluginStateMetadata, CHANNELS.readNativePluginStateMetadata]);

	using database = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(appDataPath).databasePath);
	const changed = Uint8Array.from(bytes);
	changed[0] = changed[0]! ^ 0x80;
	const update = database.prepare('UPDATE native_plugin_state_bodies SET bytes = ? WHERE body_id = ?');
	update.run(changed, stateBody.bodyId);
	try {
		await assert.rejects(runtime.exportScapeProject(project, adapter), /persisted native plug-in state body failed its content digest/u);
		assert.deepEqual(wireBodies.splice(0), []);
		assert.deepEqual(stateReads.splice(0), [CHANNELS.readNativePluginStateMetadata]);
	} finally { update.run(bytes, stateBody.bodyId); }
	beforeRead = () => { update.run(changed, stateBody.bodyId); };
	try {
		await assert.rejects(runtime.exportScapeProject(project, adapter), /persisted native plug-in state body failed its content digest/u);
		assert.deepEqual(wireBodies.splice(0), []);
		assert.deepEqual(stateReads.splice(0), [CHANNELS.readNativePluginStateMetadata, CHANNELS.readNativePluginState]);
	} finally {
		beforeRead = undefined;
		update.run(bytes, stateBody.bodyId);
	}

	const injected = await connect({}, 'foreign-metadata');
	await assert.rejects(injected.getNativePluginStateBodyMetadata(stateBody.bodyId), /descriptor identity changed/u);
	assert.deepEqual(stateReads, []);
	const legacy = await connect({}, 'legacy');
	assert.deepEqual(await legacy.getNativePluginStateBodyMetadata(stateBody.bodyId), { byteLength: bytes.byteLength, sha256: stateBody.sha256 });
	assert.deepEqual(wireBodies, [bytes.byteLength]);
	assert.deepEqual(stateReads, [CHANNELS.readNativePluginState]);
});

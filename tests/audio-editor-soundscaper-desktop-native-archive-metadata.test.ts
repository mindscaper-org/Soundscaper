/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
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
	let substituteReadBodyId: string | undefined;
	let replacementReceipt: typeof stateBody | undefined;
	let copyPhase: 'request' | 'main' | 'receipt' | undefined;
	await store.ready();
	const connect = async (owner: object, variant: 'current' | 'legacy' | 'foreign-metadata' | 'foreign-receipt' = 'current') => {
		const preload = createSoundscaperDesktopProjectLibraryMainPreloadBridge({
			async invoke(channel: string, value: unknown) {
				if (channel === CHANNELS.readNativePluginState || channel === CHANNELS.readNativePluginStateMetadata) stateReads.push(channel);
				if (channel === CHANNELS.readNativePluginState) beforeRead?.();
				const measure = channel === CHANNELS.persistNativePluginState && copyPhase !== undefined;
				if (measure) copyPhase = 'main';
				const request = channel === CHANNELS.readNativePluginState && value === stateBody.bodyId
					? substituteReadBodyId ?? value : value;
				let result: unknown;
				try { result = await handlers.get(channel)!(owner, structuredClone(request)); }
				finally { if (measure) copyPhase = 'receipt'; }
				if (channel === CHANNELS.readNativePluginState && result !== null) {
					wireBodies.push((result as { bytes: Uint8Array }).bytes.byteLength);
				}
				if (channel === CHANNELS.persistNativePluginState && replacementReceipt && variant !== 'foreign-receipt') {
					return structuredClone(replacementReceipt);
				}
				return structuredClone(replaceMetadata && channel === CHANNELS.readNativePluginStateMetadata ? foreign : result);
			},
		});
		const bridge = { ...preload };
		if (variant === 'legacy') Reflect.deleteProperty(bridge, 'readNativePluginStateMetadata');
		if (variant === 'foreign-metadata') bridge.readNativePluginStateMetadata = async () => foreign;
		if (variant === 'foreign-receipt') {
			bridge.persistNativePluginState = async (value: unknown) => {
				const persisted = await preload.persistNativePluginState(value);
				return replacementReceipt ?? persisted;
			};
		}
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
	const entry = `native-plugin-state/${stateBody.sha256}.bin`;
	const prepare = context.mock.method(DatabaseSync.prototype, 'prepare');
	try {
		assert.deepEqual(main.persistNativePluginState(bytes), stateBody);
		for (let save = 0; save < 4; save++) {
			const archive = await runtime.exportScapeProject(project, adapter);
			assert.ok(archive.blob);
			assert.deepEqual(wireBodies.splice(0), [bytes.byteLength]);
			assert.deepEqual(stateReads.splice(0), [CHANNELS.readNativePluginStateMetadata, CHANNELS.readNativePluginState]);
			assert.deepEqual(unzipSync(new Uint8Array(await archive.blob.arrayBuffer()))[entry], Uint8Array.from(bytes));
		}
	} finally { prepare.mock.restore(); }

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
	const alternateBytes = Uint8Array.from(bytes);
	alternateBytes[0] = alternateBytes[0]! ^ 0x80;
	const alternate = main.persistNativePluginState(alternateBytes);
	assert.notEqual(alternate.bodyId, stateBody.bodyId);
	assert.equal(alternate.byteLength, stateBody.byteLength);
	for (const [label, bodyStore] of [['current', adapter], ['legacy', legacy]] as const) {
		await context.test(`the ${label} renderer refuses a valid native body for a different requested ID`, async () => {
			assert.deepEqual(await bodyStore.loadNativePluginStateBody(stateBody.bodyId), Uint8Array.from(bytes));
			assert.deepEqual(await bodyStore.loadNativePluginStateBody(alternate.bodyId), alternateBytes);
			assert.equal(await bodyStore.loadNativePluginStateBody(`native-plugin-state:${'b'.repeat(64)}`), null);
			substituteReadBodyId = alternate.bodyId;
			try { await assert.rejects(bodyStore.loadNativePluginStateBody(stateBody.bodyId), /descriptor identity changed/u); }
			finally { substituteReadBodyId = undefined; }
			assert.deepEqual(await bodyStore.loadNativePluginStateBody(stateBody.bodyId), Uint8Array.from(bytes));
		});
	}

	await context.test('native persistence acknowledgement reuses its detached hashing buffers', async () => {
		const bodyLength = 8 * 1024 * 1024;
		const backing = new Uint8Array(bodyLength + 4).fill(0x55);
		const input = backing.subarray(2, bodyLength + 2).fill(0xa6);
		const pristine = input.slice();
		const sha256 = createHash('sha256').update(pristine).digest('hex');
		const expected = { kind: 'native-plugin-state' as const, bodyId: `native-plugin-state:${sha256}`, sha256, byteLength: bodyLength };
		const from = Uint8Array.from;
		const property = Object.getOwnPropertyDescriptor(Uint8Array, 'from');
		const copies = { request: 0, main: 0, receipt: 0 };
		Object.defineProperty(Uint8Array, 'from', {
			configurable: true, writable: true,
			value: function observedCopy(this: Uint8ArrayConstructor, ...args: unknown[]): unknown {
				const [source] = args;
				if (copyPhase && source instanceof Uint8Array && source.byteLength === bodyLength) copies[copyPhase]++;
				return Reflect.apply(from, this, args) as unknown;
			},
		});
		copyPhase = 'request';
		try {
			const pending = adapter.persistNativePluginStateBody(input, expected);
			backing.fill(0x41);
			assert.deepEqual(await pending, expected);
		} finally {
			copyPhase = undefined;
			if (property) Object.defineProperty(Uint8Array, 'from', property);
			else Reflect.deleteProperty(Uint8Array, 'from');
		}
		const saved = main.readNativePluginState(expected.bodyId);
		assert.ok(saved);
		assert.deepEqual(saved.bytes, pristine);

		const foreignBytes = pristine.slice();
		foreignBytes[0] = 0xff;
		replacementReceipt = main.persistNativePluginState(foreignBytes);
		assert.equal(replacementReceipt.byteLength, expected.byteLength);
		assert.notEqual(replacementReceipt.sha256, expected.sha256);
		try {
			await assert.rejects(adapter.persistNativePluginStateBody(pristine, expected), /another content identity/u);
			const rendererCheck = await connect({}, 'foreign-receipt');
			await assert.rejects(rendererCheck.persistNativePluginStateBody(pristine, expected), /another content identity/u);
		} finally { replacementReceipt = undefined; }
		assert.deepEqual(copies, { request: 2, main: 1, receipt: 0 });
	});
	const lookups = prepare.mock.calls.filter(({ arguments: [sql] }) =>
		String(sql).includes('SELECT sha256, byte_length, bytes FROM native_plugin_state_bodies'));
	assert.equal(lookups.length, 1, 'unchanged native state recapture and both archive reads share one prepared lookup');
});

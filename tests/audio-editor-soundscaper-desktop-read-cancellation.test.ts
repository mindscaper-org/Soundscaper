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
import { SoundscaperProjectRepository } from '../src/soundscaper/editor-project-repository.ts';
import { SOUNDSCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/soundscaper/editor-project-runtime-profile.ts';
import { createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { deferred, remainsPending } from './helpers/async-test-control.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { soundscaperBridge } from './helpers/soundscaper-desktop-library-bridge.ts';

void test('desktop project reads release cancelled callers without minting a write witness', { timeout: 10_000 }, async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-read-cancellation-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const store = createSoundscaperProjectStore({ indexedDB: createInstrumentedIndexedDB(), preferOpfs: false,
		storageManager: { estimate: async () => ({ usage: 0, quota: 1024 ** 3 }),
			persisted: async () => true, persist: async () => true } as unknown as StorageManager,
	});
	let main: SoundscaperDesktopProjectLibraryMain | undefined;
	let session: ReturnType<SoundscaperDesktopProjectLibraryMain['openSession']> | undefined;
	let heldReply: Readonly<{ kind: 'bundle' | 'catalog'; hold(): Promise<void> }> | null = null;
	const before = Object.getOwnPropertyDescriptor(globalThis, 'soundscaperProjectLibraryDesktop');
	try {
		const native = await SoundscaperDesktopProjectLibraryMain.start({ appDataPath, handshake,
			owner: { product: 'soundscaper', processId: process.pid, instanceId: 'read-cancellation' },
			onLeaseLost: () => undefined, testControl: null,
		});
		main = native;
		const connection = native.openSession(handshake);
		session = connection;
		const project = createSoundscaperProject({ id: 'existing-native-project' });
		const publicationId = 'ab'.repeat(24);
		await connection.beginPublication({ publicationId, expectedMetadataRevision: 0, expectedProject: null, project, bodies: [] });
		await connection.finishPublication({ publicationId });
		Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', {
			configurable: true, enumerable: true, value: Object.freeze({ v1: Object.freeze({
				...soundscaperBridge(native, connection, handshake, {}),
				async readProjectBundle(id: string) {
					const bundle = await connection.readProjectBundle(id);
					await holdReply('bundle');
					return bundle;
				},
				async listProjects() {
					const catalog = await connection.listProjects();
					await holdReply('catalog');
					return catalog;
				},
			}) }),
		});
		await store.ready();
		const renderer = await connectSoundscaperDesktopProjectLibraryRenderer(PROFILE,
			{ store: store as unknown as SoundscaperDesktopProjectLibraryShadowStore });
		assert.ok(renderer);
		const adapter = createSoundscaperDesktopProjectStoreAdapter(PROFILE,
			{ localStore: store, desktopProjectLibrary: renderer });

		for (const kind of ['bundle', 'catalog'] as const) {
			await context.test(`cancelling while a native ${kind} reply is held releases a later listing`, async () => {
				const entered = deferred<void>(), release = deferred<void>(), replied = deferred<void>();
				heldReply = { kind, async hold() { entered.resolve(); await release.promise; replied.resolve(); } };
				const controller = new AbortController();
				const reason = new DOMException('Read superseded', 'AbortError');
				const id = kind === 'bundle' ? project.id : 'missing-native-project';
				const cancelled = renderer.readProject(id, { signal: controller.signal }).then(() => null, (error: unknown) => error);
				await entered.promise;
				const laterListing = renderer.listProjects();
				try {
					controller.abort(reason);
					assert.equal(await remainsPending(cancelled), false);
					assert.equal(await cancelled, reason);
					assert.equal(await remainsPending(laterListing), false);
					assert.deepEqual((await laterListing).map(row => row.id), [project.id]);
				} finally {
					release.resolve();
					await replied.promise;
					await Promise.allSettled([cancelled, laterListing]);
				}
				const proposed = kind === 'bundle' ? { ...project, revision: 1 } : createSoundscaperProject({ id });
				await assert.rejects(renderer.publishProject({ project: proposed }), /load witness is required/u);
				assert.equal(await store.loadProject(id), null);
			});
		}

		await context.test('cancelling a fresh create releases its native absence read and an unrelated listing', async () => {
			const entered = deferred<void>(), release = deferred<void>(), replied = deferred<void>();
			heldReply = { kind: 'bundle', async hold() { entered.resolve(); await release.promise; replied.resolve(); } };
			const controller = new AbortController();
			const reason = new DOMException('Create superseded', 'AbortError');
			const proposed = createSoundscaperProject({ id: 'cancelled-fresh-create' });
			const create = adapter.createProjectIfAbsent(proposed, { signal: controller.signal }).then(() => null, (error: unknown) => error);
			await entered.promise;
			const laterListing = adapter.listProjects();
			try {
				controller.abort(reason);
				assert.equal(await remainsPending(create), false);
				assert.equal(await create, reason);
				assert.equal(await remainsPending(laterListing), false);
				assert.deepEqual((await laterListing).map(row => row.id), [project.id]);
			} finally {
				release.resolve();
				await replied.promise;
				await Promise.allSettled([create, laterListing]);
			}
			assert.equal(await connection.readProjectBundle(proposed.id), null);
			assert.equal(await store.loadProject(proposed.id), null);
			await assert.rejects(renderer.publishProject({ project: proposed }), /load witness is required/u);
		});

		await context.test('cancelling while a committed shadow write returns cannot supply a read witness', async child => {
			const entered = deferred<void>(), release = deferred<void>();
			const repository = store.projectRepository;
			assert.ok(repository instanceof SoundscaperProjectRepository);
			const create = repository.createForScapeImportIfAbsent.bind(repository);
			const observation = child.mock.method(repository, 'createForScapeImportIfAbsent', async (...args: Parameters<typeof create>) => {
				const published = await create(...args);
				entered.resolve();
				await release.promise;
				return published;
			});
			const controller = new AbortController();
			const reason = new DOMException('Read superseded after shadow commit', 'AbortError');
			const cancelled = renderer.readProject(project.id, { signal: controller.signal }).then(() => null, (error: unknown) => error);
			try {
				await entered.promise;
				controller.abort(reason);
				assert.equal(await remainsPending(cancelled), true, 'the read must join the shadow transaction');
			} finally {
				release.resolve();
				await cancelled;
				observation.mock.restore();
			}
			assert.equal(await cancelled, reason);
			assert.deepEqual(await store.loadProject(project.id), project);
			await assert.rejects(renderer.publishProject({ project: { ...project, revision: 1 } }), /load witness is required/u);
			assert.deepEqual(await renderer.readProject(project.id), project);
		});

		await context.test('a superseded create cannot use an existing project reply', async () => {
			const entered = deferred<void>(), release = deferred<void>();
			heldReply = { kind: 'bundle', async hold() { entered.resolve(); await release.promise; } };
			const reason = new DOMException('Create owner changed', 'AbortError');
			let current = true;
			const create = adapter.createProjectIfAbsent(project, { assertCurrent() { if (!current) throw reason; } })
				.then(() => null, (error: unknown) => error);
			await entered.promise;
			current = false;
			release.resolve();
			assert.equal(await create, reason);
		});
	} finally {
		if (before) Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', before);
		else Reflect.deleteProperty(globalThis, 'soundscaperProjectLibraryDesktop');
		try { await store.close(); }
		finally {
			try { await session?.close(); }
			finally {
				try { await main?.close(); }
				finally { await rm(appDataPath, { recursive: true, force: true }); }
			}
		}
	}

	async function holdReply(kind: 'bundle' | 'catalog'): Promise<void> {
		if (heldReply?.kind !== kind) return;
		const held = heldReply;
		heldReply = null;
		await held.hold();
	}
});

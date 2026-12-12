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
import { deferred, remainsPending } from './helpers/async-test-control.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { LOST_REPLY, soundscaperBridge, type ReplyFaults } from './helpers/soundscaper-desktop-library-bridge.ts';

void test('fresh desktop creation grants exactly one creator for an occupied project ID', { timeout: 10_000 }, async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-fresh-create-race-'));
	context.after(() => rm(appDataPath, { recursive: true, force: true }));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const store = createSoundscaperProjectStore({ indexedDB: createInstrumentedIndexedDB(), preferOpfs: false,
		storageManager: { estimate: async () => ({ usage: 0, quota: 1024 ** 3 }) } as unknown as StorageManager,
	});
	const main = await SoundscaperDesktopProjectLibraryMain.start({ appDataPath, handshake,
		owner: { product: 'soundscaper', processId: process.pid, instanceId: 'fresh-create-race' },
		onLeaseLost: () => undefined, testControl: null,
	});
	const session = main.openSession(handshake);
	const competingSession = main.openSession(handshake);
	const before = Object.getOwnPropertyDescriptor(globalThis, 'soundscaperProjectLibraryDesktop');
	const replyFaults: ReplyFaults = {};
	type Bundle = Awaited<ReturnType<typeof session.readProjectBundle>>;
	let transformBundleReply: ((id: string, value: Bundle) => Bundle | Promise<Bundle>) | undefined;
	let beforeBegin: (() => Promise<void>) | undefined;
	let afterAbort: ((aborted: boolean) => Promise<void>) | undefined;
	try {
		Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', {
			configurable: true, enumerable: true, value: Object.freeze({ v1: Object.freeze({
				...soundscaperBridge(main, session, handshake, replyFaults),
				async readProjectBundle(id: string) {
					const bundle = await session.readProjectBundle(id);
					return transformBundleReply ? transformBundleReply(id, bundle) : bundle;
				},
				async beginPublication(request: unknown) {
					const interleave = beforeBegin;
					beforeBegin = undefined;
					await interleave?.();
					return session.beginPublication(request);
				},
				async abortPublication(request: unknown) {
					const aborted = await session.abortPublication(request);
					await afterAbort?.(aborted);
					return aborted;
				},
			}) }),
		});
		await store.ready();
		const renderer = await connectSoundscaperDesktopProjectLibraryRenderer(PROFILE,
			{ store: store as unknown as SoundscaperDesktopProjectLibraryShadowStore });
		assert.ok(renderer);
		const adapter = createSoundscaperDesktopProjectStoreAdapter(PROFILE,
			{ localStore: store, desktopProjectLibrary: renderer });
		for (const variant of ['identical', 'different'] as const) {
			await context.test(`a shared renderer refuses the delayed ${variant} contender`, async () => {
				const original = createSoundscaperProject({ id: `shared-${variant}`, title: 'First mix' });
				const proposed = variant === 'identical' ? original : { ...original, title: 'Second mix' };
				const entered = deferred<void>(), release = deferred<void>();
				const delayed = adapter.createProjectIfAbsent(proposed, {
					admitProjectPublication() { entered.resolve(); return release.promise; },
				}).then(project => ({ project }), (error: unknown) => ({ error }));
				await entered.promise;
				try {
					assert.deepEqual(await adapter.createProjectIfAbsent(original), original);
				} finally { release.resolve(); }
				assert.deepEqual(await delayed, { project: null });
				assert.deepEqual(await readNativeProject(original.id), original);
				assert.deepEqual(await store.loadProject(original.id), original);
				assert.equal(await adapter.createProjectIfAbsent(proposed, {
					admitProjectPublication() { assert.fail('an existing project should not enter size admission'); },
				}), null);
			});
			await context.test(`a native winner precedes the renderer upload of the ${variant} contender`, async () => {
				const original = createSoundscaperProject({ id: `native-${variant}`, title: 'Native mix' });
				const proposed = variant === 'identical' ? original : { ...original, title: 'Second mix' };
				const publicationId = variant === 'identical' ? '51'.repeat(24) : '52'.repeat(24);
				beforeBegin = () => publishNative(original, publicationId);
				try { assert.equal(await adapter.createProjectIfAbsent(proposed), null); }
				finally { beforeBegin = undefined; }
				assert.deepEqual(await readNativeProject(original.id), original);
				assert.equal(await store.loadProject(original.id), null);
			});
		}
		await context.test('a native metadata change that leaves the destination vacant is still a publication refusal', async () => {
			const unrelated = createSoundscaperProject({ id: 'unrelated-native', title: 'Another mix' });
			const proposed = createSoundscaperProject({ id: 'unrelated-contender', title: 'New mix' });
			beforeBegin = () => publishNative(unrelated, '53'.repeat(24));
			try { await assert.rejects(adapter.createProjectIfAbsent(proposed), /publication-refusal:compare-and-swap/u); }
			finally { beforeBegin = undefined; }
			assert.deepEqual(await readNativeProject(unrelated.id), unrelated);
			assert.equal(await session.readProjectBundle(proposed.id), null);
		});
		await context.test('a native winner between the absence reply and catalog check makes fresh create return null', async () => {
			const original = createSoundscaperProject({ id: 'native-winner-during-absence-read', title: 'Native mix' });
			const proposed = { ...original, title: 'Losing mix' };
			let reads = 0;
			transformBundleReply = async (id, bundle) => {
				assert.equal(id, original.id);
				reads += 1;
				if (reads === 1) {
					assert.equal(bundle, null);
					await publishNative(original, '55'.repeat(24));
				}
				return bundle;
			};
			try {
				assert.equal(await adapter.createProjectIfAbsent(proposed, {
					admitProjectPublication() { assert.fail('an existing project should not enter size admission'); },
				}), null);
			} finally { transformBundleReply = undefined; }
			assert.equal(reads, 2);
			assert.deepEqual(await readNativeProject(original.id), original);
			assert.deepEqual(await store.loadProject(original.id), original);
		});
		await context.test('an occupied catalog with a persistently absent bundle fails closed after one retry', async () => {
			const original = createSoundscaperProject({ id: 'native-winner-with-unavailable-bundle', title: 'Native mix' });
			await publishNative(original, '56'.repeat(24));
			let reads = 0;
			transformBundleReply = (id, bundle) => {
				assert.equal(id, original.id);
				assert.ok(bundle);
				reads += 1;
				return null;
			};
			try {
				await assert.rejects(adapter.createProjectIfAbsent({ ...original, title: 'Losing mix' }), /absent from a catalog/u);
			} finally { transformBundleReply = undefined; }
			assert.equal(reads, 2);
			assert.deepEqual(await readNativeProject(original.id), original);
			assert.equal(await store.loadProject(original.id), null);
			await assert.rejects(renderer.publishProject({ project: { ...original, revision: 1 } }), /load witness is required/u);
		});
		await context.test('cancelling the retry releases fresh create and a later listing', async () => {
			const original = createSoundscaperProject({ id: 'native-winner-during-cancelled-absence-retry', title: 'Native mix' });
			const proposed = { ...original, title: 'Losing mix' };
			const entered = deferred<void>(), release = deferred<void>(), replied = deferred<void>();
			const controller = new AbortController();
			const reason = new DOMException('Create superseded during bundle retry', 'AbortError');
			transformBundleReply = async (id, bundle) => {
				assert.equal(id, original.id);
				if (bundle === null) await publishNative(original, '57'.repeat(24));
				else {
					entered.resolve();
					await release.promise;
					replied.resolve();
				}
				return bundle;
			};
			const create = adapter.createProjectIfAbsent(proposed, { signal: controller.signal })
				.then(() => null, (error: unknown) => error);
			try {
				assert.equal(await Promise.race([entered.promise.then(() => true), create.then(() => false)]), true);
				const laterListing = adapter.listProjects();
				controller.abort(reason);
				assert.equal(await remainsPending(create), false);
				assert.equal(await create, reason);
				assert.equal(await remainsPending(laterListing), false);
				assert.ok((await laterListing).some(row => row.id === original.id));
			} finally {
				release.resolve();
				transformBundleReply = undefined;
				await create;
			}
			await replied.promise;
			assert.deepEqual(await readNativeProject(original.id), original);
			assert.equal(await store.loadProject(original.id), null);
		});
		await context.test('losing a Begin reply cannot recover another session’s identical project as a creation', async () => {
			const project = createSoundscaperProject({ id: 'foreign-project-after-lost-begin', title: 'Identical mix' });
			beforeBegin = async () => { await publishNative(project, '54'.repeat(24)); throw LOST_REPLY; };
			try { await assert.rejects(adapter.createProjectIfAbsent(project), error => error === LOST_REPLY); }
			finally { beforeBegin = undefined; }
			assert.deepEqual(await readNativeProject(project.id), project);
			assert.equal(await store.loadProject(project.id), null);
		});
		for (const loseAbortReply of [false, true]) {
			await context.test(`a dropped Finish cannot adopt a competing identical project ${loseAbortReply ? 'without' : 'with'} its Abort reply`, async () => {
				const project = createSoundscaperProject({ id: `foreign-project-after-dropped-finish-${String(loseAbortReply)}`, title: 'Identical mix' });
				replyFaults.finishPublication = 'before';
				afterAbort = async aborted => {
					assert.equal(aborted, true);
					assert.equal(await session.readProjectBundle(project.id), null);
					await publishNative(project, (loseAbortReply ? '59' : '58').repeat(24));
					if (loseAbortReply) throw LOST_REPLY;
				};
				try {
					await assert.rejects(adapter.createProjectIfAbsent(project), error => loseAbortReply
						? error instanceof AggregateError && error.cause === LOST_REPLY : error === LOST_REPLY);
				} finally { afterAbort = undefined; }
				assert.deepEqual(await readNativeProject(project.id), project);
				assert.equal(await store.loadProject(project.id), null);
			});
		}
		await context.test('a genuinely lost Finish reply still recovers this operation’s committed project', async () => {
			const project = createSoundscaperProject({ id: 'created-with-lost-reply', title: 'Confirmed mix' });
			replyFaults.finishPublication = 'after';
			assert.deepEqual(await adapter.createProjectIfAbsent(project), project);
			assert.deepEqual(await readNativeProject(project.id), project);
			assert.deepEqual(await store.loadProject(project.id), project);
		});
	} finally {
		if (before) Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', before);
		else Reflect.deleteProperty(globalThis, 'soundscaperProjectLibraryDesktop');
		try { await store.close(); }
		finally {
			try { await Promise.all([session.close(), competingSession.close()]); }
			finally { await main.close(); }
		}
	}

	async function readNativeProject(id: string): Promise<unknown> {
		const bundle = await session.readProjectBundle(id);
		assert.ok(bundle);
		return JSON.parse(bundle.document) as unknown;
	}

	async function publishNative(project: ReturnType<typeof createSoundscaperProject>, publicationId: string): Promise<void> {
		const { metadataRevision } = await competingSession.listProjects();
		await competingSession.beginPublication({ publicationId, expectedMetadataRevision: metadataRevision,
			expectedProject: null, project, bodies: [] });
		await competingSession.finishPublication({ publicationId });
	}
});

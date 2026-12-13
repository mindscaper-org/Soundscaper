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
import { deferred, remainsPending, settle, waitFor } from './helpers/async-test-control.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { soundscaperBridge } from './helpers/soundscaper-desktop-library-bridge.ts';

type HeldReplyKind = 'bundle' | 'catalog' | 'write-fence' | 'begin-publication';

void test('desktop project reads release cancelled callers without minting a write witness', { timeout: 10_000 }, async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-read-cancellation-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const store = createSoundscaperProjectStore({ indexedDB: createInstrumentedIndexedDB(), preferOpfs: false,
		storageManager: { estimate: async () => ({ usage: 0, quota: 1024 ** 3 }),
			persisted: async () => true, persist: async () => true } as unknown as StorageManager,
	});
	let main: SoundscaperDesktopProjectLibraryMain | undefined;
	let session: ReturnType<SoundscaperDesktopProjectLibraryMain['openSession']> | undefined;
	let heldReply: Readonly<{ kind: HeldReplyKind; hold(): Promise<void> }> | null = null;
	let bundleReads = 0;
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
					bundleReads += 1;
					const bundle = await connection.readProjectBundle(id);
					await holdReply('bundle');
					return bundle;
				},
				async listProjects() {
					const catalog = await connection.listProjects();
					await holdReply('catalog');
					return catalog;
				},
				async checkProjectWriteFence(request: unknown) {
					const current = await connection.checkProjectWriteFence(request);
					await holdReply('write-fence');
					return current;
				},
				async beginPublication(request: unknown) {
					const admission = await connection.beginPublication(request);
					await holdReply('begin-publication');
					return admission;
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

		for (const kind of ['publication', 'duplicate'] as const) {
			await context.test(`cancelling ${kind} during its final catalog read preserves a later write witness`, async () => {
				const source = await renderer.readProject(project.id);
				const original = await connection.readProjectBundle(project.id);
				assert.ok(source && original);
				const entered = deferred<void>(), release = deferred<void>(), replied = deferred<void>();
				heldReply = { kind: 'catalog', async hold() { entered.resolve(); await release.promise; replied.resolve(); } };
				const controller = new AbortController();
				const reason = new DOMException('Write superseded during catalog read', 'AbortError');
				const revision = source.revision + 1;
				const cancelledCopy = 'cancelled-catalog-copy';
				const write = kind === 'publication'
					? renderer.publishProject({ project: { ...source, revision, title: 'Cancelled publication' }, signal: controller.signal })
					: renderer.duplicateProject(source.id, { id: cancelledCopy, title: 'Cancelled copy', timestamp: source.updatedAt },
						{ source, signal: controller.signal });
				const cancelled = write.then(() => null, (error: unknown) => error);
				const other = { ...source, revision, title: 'New native project revision' };
				await entered.promise;
				try {
					controller.abort(reason);
					assert.equal(await remainsPending(cancelled), false);
					assert.equal(await cancelled, reason);
					assert.deepEqual(await connection.readProjectBundle(source.id), original);
					assert.equal(await connection.readProjectBundle(cancelledCopy), null);

					const otherPublicationId = kind === 'publication' ? 'cd'.repeat(24) : 'ef'.repeat(24);
					await connection.beginPublication({ publicationId: otherPublicationId,
						expectedMetadataRevision: original.metadataRevision,
						expectedProject: { projectRevision: original.project.projectRevision, projectSha256: original.project.sha256 },
						project: other, bodies: [] });
					await connection.finishPublication({ publicationId: otherPublicationId });
					assert.deepEqual((await renderer.listProjects()).map(row => row.revision), [revision]);
					assert.deepEqual(await renderer.readProject(source.id), other);
				} finally {
					release.resolve();
					await replied.promise;
					await cancelled;
				}
				await settle();
				const edited = { ...other, revision: revision + 1, title: 'Publish from the newer witness' };
				assert.deepEqual(await renderer.publishProject({ project: edited }), edited);
			});
		}

		await context.test('an unchanged fenced save releases the renderer queue when its verification is cancelled', async () => {
			const source = await renderer.readProject(project.id);
			assert.ok(source);
			const token = await renderer.claimProjectWriteFence(source.id);
			const original = await connection.readProjectBundle(source.id);
			const entered = deferred<void>(), release = deferred<void>(), replied = deferred<void>();
			heldReply = { kind: 'write-fence', async hold() { entered.resolve(); await release.promise; replied.resolve(); } };
			const controller = new AbortController();
			const reason = new DOMException('Write superseded during fence verification', 'AbortError');
			const cancelled = renderer.publishProjectIfCurrentWithWriteFence(source, source, token, { signal: controller.signal })
				.then(() => null, (error: unknown) => error);
			await entered.promise;
			const laterListing = renderer.listProjects();
			try {
				controller.abort(reason);
				assert.equal(await remainsPending(cancelled), false);
				assert.equal(await cancelled, reason);
				assert.equal(await remainsPending(laterListing), false);
				assert.deepEqual((await laterListing).map(row => row.revision), [source.revision]);
			} finally {
				release.resolve();
				await replied.promise;
				await Promise.allSettled([cancelled, laterListing]);
			}
			assert.deepEqual(await connection.readProjectBundle(source.id), original);
			assert.deepEqual(await renderer.publishProjectIfCurrentWithWriteFence(source, source, token), source);
		});

		for (const identical of [false, true]) {
			const label = identical ? 'an identical document' : 'a different document';
			await context.test(`an unchanged save rejects a recreated entry with ${label} and the same revision`, async () => {
				const metadata = await connection.listProjects();
				const newProject = createSoundscaperProject({ id: `native-recreated-${String(identical)}` });
				const initialId = (identical ? '31' : '30').repeat(24);
				await connection.beginPublication({ publicationId: initialId, expectedMetadataRevision: metadata.metadataRevision,
					expectedProject: null, project: newProject, bodies: [] });
				await connection.finishPublication({ publicationId: initialId });
				const source = await renderer.readProject(newProject.id);
				const original = await connection.readProjectBundle(newProject.id);
				assert.ok(source && original);
				const deleted = await connection.deleteProject({ projectId: source.id,
					expectedMetadataRevision: original.metadataRevision,
					expectedProject: { projectRevision: original.project.projectRevision, projectSha256: original.project.sha256 } });
				// Publication history retains 32 completed writes before reclaiming old revisions.
				const retainedHistory = createSoundscaperProject({ id: `later-publication-history-${String(identical)}` });
				let metadataRevision = deleted.metadataRevision;
				let expectedProject: { projectRevision: number; projectSha256: string } | null = null;
				for (let revision = 0; revision < 32; revision += 1) {
					const publicationId = revision.toString(16).padStart(48, identical ? 'a' : 'b');
					await connection.beginPublication({ publicationId, expectedMetadataRevision: metadataRevision, expectedProject,
						project: { ...retainedHistory, revision }, bodies: [] });
					const result = await connection.finishPublication({ publicationId });
					metadataRevision = result.metadataRevision;
					expectedProject = { projectRevision: result.project.projectRevision, projectSha256: result.project.sha256 };
				}
				const recreated = identical ? source : { ...source, metadata: { ...source.metadata, comments: 'Another editing generation' } };
				const replacementId = (identical ? '33' : '32').repeat(24);
				await connection.beginPublication({ publicationId: replacementId, expectedMetadataRevision: metadataRevision,
					expectedProject: null, project: recreated, bodies: [] });
				const published = await connection.finishPublication({ publicationId: replacementId });
				assert.notEqual(published.project.id, original.project.id);
				assert.equal(published.project.sha256 === original.project.sha256, identical);
				assert.equal((await renderer.listProjects()).find(row => row.id === source.id)?.revision, source.revision);
				await assert.rejects(renderer.publishProject({ project: source }), /changed before confirming an unchanged save/u);
				assert.deepEqual(await connection.readProjectBundle(source.id), published);
				if (identical) {
					assert.deepEqual(await renderer.readProject(source.id), recreated);
					assert.deepEqual(await renderer.publishProject({ project: recreated }), recreated);
				}
			});
		}

		await context.test('an unchanged save revalidates once after an unrelated native catalog change', async () => {
			const project = createSoundscaperProject({ id: 'existing-unchanged-save' });
			const unrelated = createSoundscaperProject({ id: 'unrelated-catalog-change' });
			for (const [source, id] of [[project, '21'.repeat(24)], [unrelated, '22'.repeat(24)]] as const) {
				const { metadataRevision } = await connection.listProjects();
				await connection.beginPublication({ publicationId: id, expectedMetadataRevision: metadataRevision,
					expectedProject: null, project: source, bodies: [] });
				await connection.finishPublication({ publicationId: id });
				if (source === project) assert.deepEqual(await renderer.readProject(source.id), project);
			}
			const readsBefore = bundleReads;
			assert.deepEqual(await renderer.publishProject({ project }), project);
			assert.equal(bundleReads, readsBefore + 1);
			assert.deepEqual(await renderer.publishProject({ project }), project);
			assert.equal(bundleReads, readsBefore + 1);

			assert.deepEqual(await renderer.readProject(unrelated.id), unrelated);
			const edited = { ...unrelated, revision: 1, title: 'Confirmed unrelated publication' };
			assert.deepEqual(await renderer.publishProject({ project: edited }), edited);
			const readsAfterConfirmedWrite = bundleReads;
			assert.deepEqual(await renderer.publishProject({ project }), project);
			assert.equal(bundleReads, readsAfterConfirmedWrite);
		});

		const duplicateSource = createSoundscaperProject({ id: 'duplicate-preflight-source' });
		const { metadataRevision } = await connection.listProjects();
		const duplicateSourcePublicationId = '24'.repeat(24);
		await connection.beginPublication({ publicationId: duplicateSourcePublicationId, expectedMetadataRevision: metadataRevision,
			expectedProject: null, project: duplicateSource, bodies: [] });
		await connection.finishPublication({ publicationId: duplicateSourcePublicationId });
		for (const kind of ['bundle', 'catalog'] as const) {
			await context.test(`cancelling Duplicate during the initial ${kind} read releases an unrelated listing`, async () => {
				const original = await connection.readProjectBundle(duplicateSource.id);
				const expectedIds = (await connection.listProjects()).projects.map(row => row.id);
				const entered = deferred<void>(), release = deferred<void>(), replied = deferred<void>();
				heldReply = { kind, async hold() { entered.resolve(); await release.promise; replied.resolve(); } };
				const controller = new AbortController();
				const reason = new DOMException('Duplicate superseded', 'AbortError');
				const id = `cancelled-duplicate-preflight-${kind}`;
				const duplicate = adapter.duplicateProject(duplicateSource.id, { id, signal: controller.signal })
					.then(() => null, (error: unknown) => error);
				await entered.promise;
				const laterListing = adapter.listProjects();
				try {
					controller.abort(reason);
					assert.equal(await remainsPending(duplicate), false);
					assert.equal(await duplicate, reason);
					assert.equal(await remainsPending(laterListing), false);
					assert.deepEqual((await laterListing).map(row => row.id), expectedIds);
				} finally {
					release.resolve();
					await replied.promise;
					await Promise.allSettled([duplicate, laterListing]);
				}
				assert.equal(await connection.readProjectBundle(id), null);
				assert.equal(await store.loadProject(id), null);
				assert.deepEqual(await connection.readProjectBundle(duplicateSource.id), original);
			});
		}
		await context.test('a superseded Duplicate source reply cannot reconcile the shadow or mint a write witness', async () => {
			const source = createSoundscaperProject({ id: 'superseded-duplicate-source' });
			const { metadataRevision } = await connection.listProjects();
			const publicationId = '23'.repeat(24);
			await connection.beginPublication({ publicationId, expectedMetadataRevision: metadataRevision,
				expectedProject: null, project: source, bodies: [] });
			await connection.finishPublication({ publicationId });
			const entered = deferred<void>(), release = deferred<void>();
			heldReply = { kind: 'bundle', async hold() { entered.resolve(); await release.promise; } };
			const reason = new DOMException('Duplicate owner changed', 'AbortError');
			let current = true;
			const id = 'superseded-duplicate-copy';
			const duplicate = adapter.duplicateProject(source.id, { id, assertCurrent() { if (!current) throw reason; } })
				.then(() => null, (error: unknown) => error);
			await entered.promise;
			current = false;
			release.resolve();
			assert.equal(await duplicate, reason);
			assert.equal(await store.loadProject(source.id), null);
			assert.equal(await connection.readProjectBundle(id), null);
			await assert.rejects(renderer.publishProject({ project: { ...source, revision: 1 } }), /load witness is required/u);
			const copy = await adapter.duplicateProject(source.id, { id });
			assert.equal(copy.id, id);
			assert.deepEqual(await store.loadProject(id), copy);
		});

		for (const [index, kind] of ['Scape import', 'conditional save', 'fenced conditional save'].entries()) {
			await context.test(`a superseded ${kind} bundle reply cannot create the shadow or mint a write witness`, async () => {
				const source = createSoundscaperProject({ id: `superseded-write-${index}`, title: 'Native project' });
				const edited = { ...source, revision: 1, title: 'Superseded edit' };
				const { metadataRevision } = await connection.listProjects();
				const publicationId = `3${index}`.repeat(24);
				await connection.beginPublication({ publicationId, expectedMetadataRevision: metadataRevision,
					expectedProject: null, project: source, bodies: [] });
				const nativeBundle = await connection.finishPublication({ publicationId });
				const token = await renderer.claimProjectWriteFence(source.id);
				assert.equal(await store.loadProject(source.id), null);

				const entered = deferred<void>(), release = deferred<void>();
				heldReply = { kind: 'bundle', async hold() { entered.resolve(); await release.promise; } };
				const reason = new DOMException('Write owner changed', 'AbortError');
				let current = true;
				const options = { assertCurrent() { if (!current) throw reason; } };
				const write = kind === 'Scape import' ? adapter.createScapeProjectIfAbsent(edited, options)
					: kind === 'conditional save' ? adapter.saveProjectIfCurrent(source, edited, options)
						: adapter.saveProjectIfCurrentWithWriteFence(source, edited, token, options);
				const outcome = write.then(() => null, (error: unknown) => error);
				try {
					assert.equal(await Promise.race([entered.promise.then(() => true), outcome.then(() => false)]), true);
					current = false;
				} finally { release.resolve(); }
				assert.equal(await outcome, reason);
				assert.equal(await store.loadProject(source.id), null);
				assert.deepEqual(await connection.readProjectBundle(source.id), nativeBundle);
				await assert.rejects(renderer.publishProject({ project: edited }), /load witness is required/u);
			});
		}

		await context.test('a cancelled create retires its Main upload while the Begin reply is still held', async () => {
			const entered = deferred<void>(), release = deferred<void>(), replied = deferred<void>();
			heldReply = { kind: 'begin-publication', async hold() { entered.resolve(); await release.promise; replied.resolve(); } };
			const controller = new AbortController();
			const reason = new DOMException('Create superseded before its Begin reply', 'AbortError');
			const proposed = createSoundscaperProject({ id: 'cancelled-begin-create', title: 'Cancelled operation' });
			const outcome = adapter.createProjectIfAbsent(proposed, { signal: controller.signal }).then(() => null, (error: unknown) => error);
			const admitted = await Promise.race([entered.promise.then(() => true), outcome.then(() => false)]);
			try {
				assert.equal(admitted, true);
				assert.equal(native.snapshot().activePublication, true);
				controller.abort(reason);
				await waitFor(() => !native.snapshot().activePublication, 'the cancelled Main upload to retire before the Begin reply', { delayMs: 5 });
				assert.equal(await outcome, reason);
				assert.equal(await connection.readProjectBundle(proposed.id), null);
				assert.equal(await store.loadProject(proposed.id), null);
				const successor = { ...proposed, title: 'Current operation' };
				assert.deepEqual(await adapter.createProjectIfAbsent(successor), successor);
				assert.equal((await connection.readProjectBundle(proposed.id))?.document, JSON.stringify(successor));
				assert.deepEqual(await store.loadProject(proposed.id), successor);
			} finally {
				release.resolve();
				if (admitted) await replied.promise;
				await outcome;
			}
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

	async function holdReply(kind: HeldReplyKind): Promise<void> {
		if (heldReply?.kind !== kind) return;
		const held = heldReply;
		heldReply = null;
		await held.hold();
	}
});

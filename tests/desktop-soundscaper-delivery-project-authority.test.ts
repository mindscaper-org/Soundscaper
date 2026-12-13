/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { exactOriginalFileIdentity } from '../desktop/original-file-identity.ts';
import { OriginalFileOverwriteStore } from '../desktop/original-file-overwrite.ts';
import { ProjectFileAssociations } from '../desktop/project-file-associations.ts';
import { startLoadedDesktopProjectLibraryProductRuntime } from '../desktop/project-library-product-runtime.js';
import { SOUNDSCAPER_DELIVERY_MAIN_CHANNELS as CHANNELS } from '../desktop/soundscaper-delivery-main-channels.ts';
import type { SoundscaperDeliveryMainIpcOptions } from '../desktop/soundscaper-delivery-main-ipc.ts';
import { createSoundscaperDesktopProjectLibraryHandshake } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { deferred } from './helpers/async-test-control.ts';

test('a concurrent Scape save cannot bind delivery to an older native project revision', { timeout: 10_000 }, async context => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-project-authority-'));
	context.after(() => rm(root, { force: true, recursive: true }));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const localOwner = { product: 'soundscaper' as const, processId: process.pid, instanceId: 'native-authority-test' };
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath: root, handshake, owner: localOwner, onLeaseLost: () => undefined, testControl: null,
	});
	const archiveStore = createSoundscaperEphemeralProjectStore();
	const archiveRuntime = createSoundscaperScapeNativeRuntime();
	const path = join(root, 'master.sscape');
	const renderer = {};
	const originals = new OriginalFileOverwriteStore({
		reads: { resolveOriginalFileGrant: async () => ({ path, identity: exactOriginalFileIdentity(await lstat(path, { bigint: true })) }) },
		targets: { registerPath: () => { throw new Error('No overwrite grant requested'); } },
		acceptsFile: () => false, cleanDisplayName: name => name, maximumCount: 10,
	});
	try {
		const nativeLibrary = await startLoadedDesktopProjectLibraryProductRuntime({
			productId: 'soundscaper', productName: 'Soundscaper', generation: '1.0', appDataPath: root,
			owner: localOwner, onLeaseLost: () => undefined, leaseTestControl: null, confirmFileSizeWarning: undefined,
			createHandshake: () => handshake, startHost: () => Promise.resolve(main), registerIpc: () => undefined,
		});
		const projectAuthority = nativeLibrary.soundscaperDeliveryProjectAuthority();
		assert.ok(projectAuthority);
		const files = new ProjectFileAssociations(join(root, 'associations.json'), originals);
		const initial = createSoundscaperProject({ id: 'delivery-project-generation', title: 'First master' });
		const session = main.openSession(handshake);
		let previous: Awaited<ReturnType<typeof session.finishPublication>> | null = null;
		const save = async (project: typeof initial) => {
			const publicationId = String(project.revision + 1).repeat(48);
			await session.beginPublication({ publicationId, expectedMetadataRevision: previous?.metadataRevision ?? 0,
				expectedProject: previous ? { projectRevision: previous.project.projectRevision, projectSha256: previous.project.sha256 } : null,
				project, bodies: [] });
			previous = await session.finishPublication({ publicationId });
			const { blob } = await archiveRuntime.exportScapeProject(project, archiveStore);
			assert.ok(blob);
			const bytes = new Uint8Array(await blob.arrayBuffer());
			await writeFile(path, bytes);
			const original = await originals.registerRead('selected-project', { owner: renderer });
			assert.ok(original);
			await files.remember(project.id, original.id, previous.project.sha256, renderer);
			return createHash('sha256').update('soundscaper-delivery-scape-file-v1\0').update(bytes).digest('hex');
		};
		const originalSha256 = await save(initial);
		const makeGate = () => ({ entered: deferred<void>(), release: deferred<void>() });
		let archiveGate: ReturnType<typeof makeGate> | undefined;
		let libraryGate: ReturnType<typeof makeGate> | undefined;
		let nativeReads = 0;
		const handlers = new Map<string, Parameters<SoundscaperDeliveryMainIpcOptions['handle']>[1]>();
		const { startSoundscaperDeliveryRegistration } = await loadRegistration();
		const registration = await startSoundscaperDeliveryRegistration({
			productId: 'soundscaper', releaseChannel: 'preview', userDataPath: root,
			nativePayloadLocation: { applicationRoot: root }, instanceId: 'delivery-project-authority', processId: process.pid,
			projectLibraryRuntime: { soundscaperDeliveryProjectAuthority: () => ({
				readProjectAuthority: async (projectId: string) => {
					nativeReads++;
					const observed = await projectAuthority.readProjectAuthority(projectId);
					const gate = libraryGate;
					libraryGate = undefined;
					if (gate) { gate.entered.resolve(); await gate.release.promise; }
					return observed;
				},
			}) },
			projectFiles: { deliveryDigest: async (projectId: string) => {
				const gate = archiveGate;
				archiveGate = undefined;
				if (gate) { gate.entered.resolve(); await gate.release.promise; }
				return files.deliveryDigest(projectId);
			} },
			handle: (channel: string, handler: Parameters<SoundscaperDeliveryMainIpcOptions['handle']>[1]) => { handlers.set(channel, handler); },
			removeHandler: (channel: string) => { handlers.delete(channel); },
			on: () => undefined, removeListener: () => undefined, ownerFor: () => renderer, windowFor: () => ({}),
			dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
		});
		assert.ok(registration);
		try {
			const read = () => Promise.resolve(handlers.get(CHANNELS.projectIdentity)!(renderer, { projectId: initial.id }));
			const expected = (projectRevision: number, projectSha256: string) => ({ projectId: initial.id, projectRevision, projectSha256 });
			assert.deepEqual(await read(), expected(initial.revision, originalSha256));
			assert.equal(nativeReads, 1);
			const waitingForArchive = makeGate();
			archiveGate = waitingForArchive;
			const olderRequest = read();
			const updated = { ...initial, revision: initial.revision + 1, title: 'Second master' };
			let updatedSha256: string;
			try {
				await Promise.race([waitingForArchive.entered.promise, olderRequest]);
				updatedSha256 = await save(updated);
			} finally { waitingForArchive.release.resolve(); }
			assert.notEqual(updatedSha256, originalSha256);
			assert.deepEqual(await olderRequest, expected(updated.revision, updatedSha256));
			assert.equal(nativeReads, 2);

			const waitingForLibrary = makeGate();
			libraryGate = waitingForLibrary;
			const mismatched = read();
			const latest = { ...updated, revision: updated.revision + 1, title: 'Third master' };
			let latestSha256: string;
			try {
				await Promise.race([waitingForLibrary.entered.promise, mismatched]);
				latestSha256 = await save(latest);
			} finally { waitingForLibrary.release.resolve(); }
			assert.equal(await mismatched, null);
			assert.deepEqual(await read(), expected(latest.revision, latestSha256));
			assert.equal(nativeReads, 4);
			await rm(path);
			assert.equal(await read(), null);
			assert.equal(nativeReads, 4, 'an unavailable archive requires no native bundle read');
		} finally { await registration.dispose(); }
	} finally {
		originals.dispose();
		try { await archiveStore.close(); } finally { await main.close(); }
	}
});

async function loadRegistration() {
	const registrationUrl = new URL('../desktop/soundscaper-delivery-registration.mjs', import.meta.url).href;
	const compiledPrefix = './project-library-runtime/desktop/';
	const hooks = registerHooks({ resolve(specifier, options, nextResolve) {
		if (options.parentURL === registrationUrl && specifier.startsWith(compiledPrefix)) {
			return nextResolve(`./${specifier.slice(compiledPrefix.length).replace(/\.js$/u, '.ts')}`, options);
		}
		return nextResolve(specifier, options);
	} });
	try { return await import('../desktop/soundscaper-delivery-registration.mjs'); }
	finally { hooks.deregister(); }
}

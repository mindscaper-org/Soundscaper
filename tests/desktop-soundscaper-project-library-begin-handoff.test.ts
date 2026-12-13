/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import filesystem, { mkdtemp, readdir, rm } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { registerSoundscaperDesktopProjectLibraryMainIpc } from '../desktop/soundscaper-project-library-main-ipc.ts';
import { createSoundscaperDesktopProjectLibraryMainPreloadBridge } from '../desktop/soundscaper-project-library-main-preload.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { deferred, remainsPending } from './helpers/async-test-control.ts';

for (const retirement of ['abort', 'revoke'] as const) {
	test(`native Begin refuses its completed stage after renderer ${retirement}`, { timeout: 10_000 }, async context => {
		const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-retired-begin-'));
		context.after(() => rm(appDataPath, { recursive: true, force: true }));
		const handshake = createSoundscaperDesktopProjectLibraryHandshake();
		const main = await SoundscaperDesktopProjectLibraryMain.start({
			appDataPath, handshake, onLeaseLost: () => undefined, testControl: null,
			owner: { product: 'soundscaper', processId: process.pid, instanceId: `native-begin-${retirement}` },
		});
		const handlers = new Map<string, (event: unknown, request: unknown) => unknown>();
		const registration = registerSoundscaperDesktopProjectLibraryMainIpc({ main,
			handle: (channel: string, handler: (event: unknown, request: unknown) => unknown) => { handlers.set(channel, handler); },
			removeHandler: (channel: string) => { handlers.delete(channel); }, ownerFor: (event: unknown) => event,
		});
		const bridgeFor = (owner: object) => createSoundscaperDesktopProjectLibraryMainPreloadBridge({
			invoke: async (channel: string, request?: unknown) => {
				const handler = handlers.get(channel);
				assert.ok(handler);
				return handler(owner, request);
			},
		});
		try {
			const renderer = {};
			const bridge = bridgeFor(renderer);
			await bridge.connect();
			const project = createSoundscaperProject({ id: 'retired-begin', title: 'The exact retried document' });
			const publicationId = 'c'.repeat(48);
			const request = { publicationId, expectedMetadataRevision: 0, expectedProject: null, project, bodies: [] };
			const { libraryRoot, databasePath } = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
			const stageRoot = join(libraryRoot, 'stage');
			const reached = deferred<void>();
			const release = deferred<void>();
			const resume = () => { release.resolve(); };
			const open = filesystem.open;
			let held = false;
			const probe = context.mock.method(filesystem, 'open', async (...args: Parameters<typeof open>) => {
				const handle = await open(...args);
				const [path, flags] = args;
				if (!held && typeof path === 'string' && dirname(path) === stageRoot && typeof flags === 'number'
					&& (flags & (constants.O_WRONLY | constants.O_RDWR)) === constants.O_RDONLY) {
					held = true;
					const close = handle.close.bind(handle);
					context.mock.method(handle, 'close', async () => {
						await close();
						reached.resolve();
						await release.promise;
					});
				}
				return handle;
			});
			syncBuiltinESMExports();
			context.signal.addEventListener('abort', resume, { once: true });
			const beginning = bridge.beginPublication(request);
			const attempted = beginning.then(value => ({ value }), (error: unknown) => ({ error }));
			try {
				await Promise.race([reached.promise, attempted.then(() => assert.fail('Begin settled before the verified stage closed'))]);
				assert.equal(main.snapshot().activePublication, true);
				const retiring = retirement === 'abort' ? bridge.abortPublication({ publicationId }) : registration.revokeOwner(renderer);
				try { assert.equal(await remainsPending(retiring), true); }
				finally { resume(); }
				assert.equal(await retiring, retirement === 'abort' ? true : undefined);
			} finally {
				resume();
				context.signal.removeEventListener('abort', resume);
				probe.mock.restore();
				syncBuiltinESMExports();
			}
			assert.equal(main.snapshot().activePublication, false);
			assert.deepEqual(await readdir(stageRoot), []);
			using database = new DatabaseSync(databasePath);
			assert.equal(database.prepare('SELECT count(*) AS count FROM publication_journal').get()?.count, 0);
			assert.equal(database.prepare('SELECT count(*) AS count FROM project_revisions').get()?.count, 0);
			const successor = retirement === 'abort' ? bridge : bridgeFor({});
			await successor.connect();
			assert.equal(await successor.readProjectBundle(project.id), null);
			assert.deepEqual((await successor.beginPublication(request)).requiredBodyIndexes, []);
			const saved = await successor.finishPublication({ publicationId });
			assert.equal(saved.document, JSON.stringify(project));
			assert.deepEqual(await successor.readProjectBundle(project.id), saved);
			await assert.rejects(beginning, retirement === 'abort' ? /renderer publication was aborted/u : /main session is closed/u);
		} finally {
			try { await registration.dispose(); } finally { await main.close(); }
		}
	});
}

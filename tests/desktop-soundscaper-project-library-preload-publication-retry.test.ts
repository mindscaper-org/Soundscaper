/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import test from 'node:test';

import { createSoundscaperDesktopProjectLibraryHandshake } from '../desktop/soundscaper-project-library-contract.ts';
import {
	registerSoundscaperDesktopProjectLibraryMainIpc,
	SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS as channels,
} from '../desktop/soundscaper-project-library-main-ipc.ts';
import { createSoundscaperDesktopProjectLibraryMainPreloadBridge } from '../desktop/soundscaper-project-library-main-preload.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { deferred } from './helpers/async-test-control.ts';
import { allocateTestTempDirectory } from './helpers/test-temp-directory.ts';

for (const operation of ['beginPublication', 'abortPublication', 'finishPublication'] as const) {
	test(`a delayed ${operation} reply preserves a same-ID native upload retry`, async context => {
		const root = await allocateTestTempDirectory('soundscaper-preload-upload-retry-');
		const main = await SoundscaperDesktopProjectLibraryMain.start({
			appDataPath: root,
			owner: { product: 'soundscaper', processId: process.pid, instanceId: 'preload-upload-retry' },
			handshake: createSoundscaperDesktopProjectLibraryHandshake(),
			onLeaseLost: () => undefined,
			testControl: null,
		}).catch(async (error: unknown) => {
			await rm(root, { force: true, recursive: true }).catch(() => undefined);
			throw error;
		});
		context.after(async () => {
			try { await main.close(); } finally { await rm(root, { force: true, recursive: true }); }
		});
		const handlers = new Map<string, (event: unknown, value?: unknown) => unknown>();
		const registration = registerSoundscaperDesktopProjectLibraryMainIpc({
			main,
			handle: (channel: string, handler: (event: unknown, value?: unknown) => unknown) => {
				handlers.set(channel, handler);
			},
			removeHandler: (channel: string) => { handlers.delete(channel); },
			ownerFor: (event: unknown) => event,
		});
		try {
			const owner = {};
			const completedInMain = deferred<void>();
			const deliverReply = deferred<void>();
			const lostBegin = new Error('The previous native Begin reply was lost');
			let hold = true;
			const bridge = createSoundscaperDesktopProjectLibraryMainPreloadBridge({
				invoke: async (channel: string, value?: unknown) => {
					const handler = handlers.get(channel);
					assert.ok(handler);
					const result = await handler(owner, value);
					if (channel === channels[operation] && hold) {
						hold = false;
						completedInMain.resolve();
						await deliverReply.promise;
						if (operation === 'beginPublication') throw lostBegin;
					}
					return result;
				},
			});
			await bridge.connect();
			const publicationId = 'c'.repeat(48);
			const key = { publicationId };
			const first = createSoundscaperProject({ id: 'old-upload', title: 'First native project' });
			const request = { ...key, expectedMetadataRevision: 0, expectedProject: null, project: first, bodies: [] };
			if (operation !== 'beginPublication') await bridge.beginPublication(request);
			const previous = operation === 'beginPublication' ? bridge.beginPublication(request) : bridge[operation](key);
			const receipt = previous.then(result => ({ result }), (error: unknown) => ({ error }));
			try {
				await Promise.race([completedInMain.promise, receipt.then(() => assert.fail('The previous reply did not wait for delivery.'))]);
				const finished = operation === 'finishPublication';
				assert.equal(await bridge.abortPublication(key), operation === 'beginPublication');
				assert.equal(main.snapshot().activePublication, false);
				assert.equal((await bridge.readProjectBundle(first.id))?.document ?? null, finished ? JSON.stringify(first) : null);

				const retry = { ...first, id: finished ? 'next-upload' : first.id, title: 'Retry native project' };
				const admission = await bridge.beginPublication({
					...request, project: retry, expectedMetadataRevision: finished ? 1 : 0,
				});
				assert.equal(main.snapshot().activePublication, true);
				deliverReply.resolve();
				const settled = await receipt;
				if (operation === 'beginPublication') assert.deepEqual(settled, { error: lostBegin });
				else if (operation === 'abortPublication') assert.deepEqual(settled, { result: true });
				else {
					assert.ok('result' in settled && typeof settled.result === 'object' && 'document' in settled.result);
					assert.equal(settled.result.document, JSON.stringify(first));
				}
				const published = await bridge.finishPublication(key);
				assert.equal(published.project.id, admission.projectEntryId);
				assert.equal(published.document, JSON.stringify(retry));
				assert.equal((await bridge.readProjectBundle(retry.id))?.document, JSON.stringify(retry));
				assert.equal(main.snapshot().activePublication, false);
				assert.equal(await bridge.abortPublication(key), false);
			} finally {
				deliverReply.resolve();
				await receipt;
			}
		} finally { await registration.dispose(); }
	});
}

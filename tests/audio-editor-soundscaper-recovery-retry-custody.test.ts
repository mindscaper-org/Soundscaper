/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeProjectIdKey } from '../src/common/editor/project-validation-primitives.ts';
import { RECORDING_RECOVERY_KEY_PREFIX } from '../src/common/editor/storage/recording-recovery-journal-repository.ts';
import { bindSoundscaperProjectRecovery } from '../src/soundscaper/editor-project-recovery-binding.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { deferred } from './helpers/async-test-control.ts';

for (const state of ['edited', 'deleted'] as const) {
	void test(`retry cannot reopen a recovery copy after it was ${state}`, async context => {
		const store = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await store.close(); });
		const original = createSoundscaperProject({ id: `retry-${state}-origin`, title: 'Field recording' });
		await store.saveProject(original);
		let publications = 0;
		const create = store.createProjectIfAbsent.bind(store);
		store.createProjectIfAbsent = async (...args) => { publications++; return create(...args); };
		const activationFailure = new Error('Temporary activation failure');
		const opened: string[] = [];
		const recovery = bindSoundscaperProjectRecovery(store, project => {
			opened.push(project.id);
			if (opened.length === 1) throw activationFailure;
		});
		const inspection = await recovery.inspect(original.id);
		await assert.rejects(recovery.recover(inspection, 0), error => error === activationFailure);
		assert.equal(publications, 1);
		const copyId = opened[0];
		assert.ok(copyId);
		const saved = await store.loadProject(copyId);
		assert.ok(saved);
		if (state === 'edited') {
			await store.saveProject({ ...saved, revision: 1, title: 'Edited recovered project' });
		} else {
			const staleRows = await store.readProjectRecoveryCandidates(copyId);
			await store.deleteProject(copyId);
			const read = store.readProjectRecoveryCandidates.bind(store);
			store.readProjectRecoveryCandidates = async id => id === copyId ? staleRows : read(id);
		}
		const latest = await store.loadProject(copyId);
		assert.equal(latest?.title, state === 'edited' ? 'Edited recovered project' : undefined);
		await assert.rejects(recovery.recover(inspection, 0), /saved recovered copy.*changed/iu);
		assert.deepEqual(opened, [copyId]);
		assert.equal(publications, 1);
		assert.deepEqual(await store.loadProject(copyId), latest);
		assert.deepEqual(await store.loadProject(original.id), original);
	});

	void test(`first activation refuses a copy ${state} during the recording checkpoint lookup`, async context => {
		const store = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await store.close(); });
		const original = createSoundscaperProject({ id: `initial-${state}-origin`, title: 'Field recording' });
		await store.saveProject(original);
		const entered = deferred<void>();
		const resume = deferred<void>();
		const analysis = store.analysisRepository;
		const get = analysis.get.bind(analysis);
		const originKey = `${RECORDING_RECOVERY_KEY_PREFIX}${encodeProjectIdKey(original.id)}`;
		context.mock.method(analysis, 'get', async (key: string) => {
			if (key === originKey) { entered.resolve(); await resume.promise; }
			return get(key);
		});
		const create = store.createProjectIfAbsent.bind(store);
		const copyIds: string[] = [];
		context.mock.method(store, 'createProjectIfAbsent', async (...args: Parameters<typeof create>) => {
			const saved = await create(...args);
			assert.ok(saved);
			copyIds.push(saved.id);
			return saved;
		});
		const opened: string[] = [];
		const recovery = bindSoundscaperProjectRecovery(store, project => { opened.push(project.id); });
		const inspection = await recovery.inspect(original.id);
		const pending = recovery.recover(inspection, 0);
		let savedAfterChange: Awaited<ReturnType<typeof store.loadProject>>;
		try {
			await Promise.race([entered.promise, pending.then(() => assert.fail('Activated before checking the recording checkpoints.'))]);
			const copyId = copyIds[0];
			assert.ok(copyId);
			const saved = await store.loadProject(copyId);
			assert.ok(saved);
			if (state === 'edited') await store.saveProject({ ...saved, revision: 1, title: 'Edited while recovering' });
			else await store.deleteProject(copyId);
			savedAfterChange = await store.loadProject(copyId);
			assert.equal(savedAfterChange?.title, state === 'edited' ? 'Edited while recovering' : undefined);
		} finally { resume.resolve(); }
		await assert.rejects(pending, /saved recovered copy.*changed/iu);
		await assert.rejects(recovery.recover(inspection, 0), /saved recovered copy.*changed/iu);
		assert.deepEqual(opened, []);
		assert.equal(copyIds.length, 1);
		assert.deepEqual(await store.loadProject(copyIds[0]!), savedAfterChange);
		assert.deepEqual(await store.loadProject(original.id), original);
	});
}

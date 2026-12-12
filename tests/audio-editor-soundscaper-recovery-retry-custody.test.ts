/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { bindSoundscaperProjectRecovery } from '../src/soundscaper/editor-project-recovery-binding.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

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
}

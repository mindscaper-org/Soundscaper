/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createSoundscaperProjectRecoveryActions } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

for (const wrongOwner of [{ id: 'foreign-project' }, { schemaFamily: 'framescaper' }] as const) {
	void test(`recovery ignores the title of a current row with a different ${'id' in wrongOwner ? 'identity' : 'family'}`, async context => {
		const store = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await store.close(); });
		const original = createSoundscaperProject({ id: 'field-recording', title: 'Field recording' });
		await store.saveProject(original);
		const damaged = { ...original, ...wrongOwner, title: 'Unrelated project', revision: original.revision + 1 };
		store.memory.projects.set(original.id, damaged);
		const actions = createSoundscaperProjectRecoveryActions(store);
		const inspection = await actions.inspect(original.id);
		assert.equal(inspection.candidates[0]?.status, 'unrecoverable');
		const revision = inspection.candidates.findIndex(candidate => candidate.status === 'usable');
		assert.ok(revision >= 0);
		const recovered = await actions.recover(inspection, revision);
		assert.equal(inspection.title, original.title);
		assert.equal(recovered.project.title, 'Field recording (recovered)');
		assert.deepEqual(await store.loadProject(recovered.project.id), recovered.project);
		assert.deepEqual(store.memory.projects.get(original.id), damaged);
	});
}

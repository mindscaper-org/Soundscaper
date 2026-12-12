/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { sameProjectSnapshot } from '../src/common/editor/storage/project-snapshot-equality.ts';
import { inspectSoundscaperProjectRecovery } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

void test('recovery prepares equal saved replicas once and still reviews a divergent row independently', async context => {
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
	const project = createSoundscaperProject({ id: 'replica-preparation', title: 'Field recording' });
	await store.saveProject(project);
	const [current, retained] = await store.readProjectRecoveryCandidates(project.id);
	assert.ok(current && retained);
	assert.equal(current.kind, 'current');
	assert.equal(retained.kind, 'revision');
	assert.equal(current.revision, project.revision);
	assert.equal(current.revision, retained.revision);
	assert.notEqual(current.project, retained.project);
	assert.equal(sameProjectSnapshot(current.project, retained.project), true);
	const different = { ...retained, key: 'other-replica', project: { ...project, title: 'Alternate project' } };
	store.readProjectRecoveryCandidates = async () => [current, { ...retained, diagnostic: 'Review retained checksum.' }, different];
	const clone = globalThis.structuredClone;
	const prepared: unknown[] = [];
	const observation = context.mock.method(globalThis, 'structuredClone', <Value>(value: Value, options?: StructuredSerializeOptions): Value => {
		if (value && typeof value === 'object' && 'id' in value && value.id === project.id && 'title' in value) prepared.push(value.title);
		return clone(value, options);
	});
	try {
		const inspection = await inspectSoundscaperProjectRecovery(store, project.id);
		assert.deepEqual(inspection.candidates.map(({ key, kind, status, error }) => ({ key, kind, status, error })), [
			{ key: current.key, kind: 'current', status: 'usable', error: null },
			{ key: retained.key, kind: 'revision', status: 'usable', error: 'Review retained checksum.' },
			{ key: different.key, kind: 'revision', status: 'usable', error: null },
		]);
		assert.deepEqual(prepared, ['Field recording', 'Alternate project']);
	} finally { observation.mock.restore(); }
});

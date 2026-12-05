/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { importProjectTransferBundle } from '../src/common/transfer/project-transfer-bundle.ts';
import type { ProjectTransferImportStore } from '../src/common/transfer/project-transfer-bundle-admission.ts';
import { archiveBytes, createFakeArchive, FakeStore } from './project-transfer-bundle-fixture.ts';

test('cancelling after a partial import clears only the project that import published', async () => {
	const archive = createFakeArchive();
	const receiving = new FakeStore([{ id: 'existing', title: 'Keep' }]);
	const controller = new AbortController();
	const result = await importProjectTransferBundle({
		store: receiving,
		inspectProject: archive.inspectProject,
		importProject: async (input, store, options) => {
			await archive.importProject(input, store, options);
			controller.abort(new DOMException('The receive window closed.', 'AbortError'));
			throw controller.signal.reason;
		},
		entries: [{ bytes: archiveBytes({ id: 'project-a', title: 'A' }) }],
		signal: controller.signal,
	});

	assert.equal(result.completed, false);
	assert.equal(result.stopped?.code, 'aborted');
	assert.equal(result.stopped?.index, 0);
	assert.deepEqual(result.entries, []);
	assert.deepEqual([...receiving.projects.keys()], ['existing']);
	assert.deepEqual(receiving.deletions, ['project-a']);
});

test('a failed import reports its retained project when exact cleanup is unavailable', async () => {
	const cases = [
		{
			install(store: FakeStore): void {
				store.onLoad = (id) => {
					if (id === 'project-a' && store.projects.has(id)) throw new Error('library unavailable');
				};
			},
			deleteProjectIfCurrent: async () => { throw new Error('must not delete after a failed lookup'); },
			reason: /could not be checked for residue: library unavailable/u,
		},
		{ deleteProjectIfCurrent: undefined, reason: /cannot delete an exact document/u },
		{
			deleteProjectIfCurrent: async () => { throw new Error('cleanup unavailable'); },
			reason: /could not be removed: cleanup unavailable/u,
		},
	];
	for (const { install, deleteProjectIfCurrent, reason } of cases) {
		const receiving = new FakeStore([{ id: 'existing', title: 'Keep' }]);
		install?.(receiving);
		const store: ProjectTransferImportStore = {
			loadProject: receiving.loadProject.bind(receiving),
			createScapeProjectIfAbsent: receiving.createScapeProjectIfAbsent.bind(receiving),
			deleteProjectIfCurrent,
		};
		const archive = createFakeArchive({ failImport: () => new Error('write failed'), partialWriteOnFailure: true });
		const result = await importProjectTransferBundle({
			store,
			inspectProject: archive.inspectProject,
			importProject: archive.importProject,
			entries: [{ bytes: archiveBytes({ id: 'project-a', title: 'A' }) }],
		});
		assert.equal(result.completed, true);
		assert.equal(result.entries[0]?.outcome, 'failed');
		assert.equal(result.entries[0]?.residue, 'retained');
		assert.match(result.entries[0]?.reason ?? '', reason);
		assert.deepEqual([...receiving.projects.keys()], ['existing', 'project-a']);
		assert.deepEqual(receiving.deletions, []);
	}
});

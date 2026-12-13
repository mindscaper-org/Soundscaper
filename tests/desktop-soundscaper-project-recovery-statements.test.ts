/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { listSoundscaperDesktopProjectRecoverySummaries } from '../desktop/soundscaper-project-recovery-reader.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

test('native Recovery prepares its SQLite reads once while observing changed retained rows', async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-recovery-statements-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, onLeaseLost: () => undefined, testControl: null,
		owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-recovery-statements' },
	}).catch(async (error: unknown) => {
		await rm(appDataPath, { recursive: true, force: true }).catch(() => undefined);
		throw error;
	});
	context.after(async () => {
		try { await main.close(); } finally { await rm(appDataPath, { recursive: true, force: true }); }
	});
	const session = main.openSession(handshake);
	const original = createSoundscaperProject({ id: 'real-native-recovery-project', title: 'First native title' });
	const starting = '1'.repeat(48);
	await session.beginPublication({ publicationId: starting, expectedMetadataRevision: 0, expectedProject: null,
		project: original, bodies: [] });
	const first = await session.finishPublication({ publicationId: starting });
	const current = { ...original, revision: 1, title: 'Second native title' };
	const saving = '2'.repeat(48);
	await session.beginPublication({ publicationId: saving, expectedMetadataRevision: first.metadataRevision,
		expectedProject: { projectRevision: first.project.projectRevision, projectSha256: first.project.sha256 }, project: current, bodies: [] });
	const second = await session.finishPublication({ publicationId: saving });
	const previousSelection = { projectId: original.id, revision: 0 };
	const currentSelection = { projectId: original.id, revision: 1 };
	const summary = [{ id: current.id, title: current.title, revision: 1 }];
	const prepare = context.mock.method(DatabaseSync.prototype, 'prepare');
	try {
		for (let refresh = 0; refresh < 12; refresh += 1) {
			assert.deepEqual(main.listProjectRecoverySummaries(), summary);
			const candidates = main.readProjectRecoveryCandidates(original.id);
			assert.deepEqual(candidates.map(candidate => ({ kind: candidate.kind, project: candidate.project })), [
				{ kind: 'current', project: current }, { kind: 'revision', project: original },
			]);
			assert.deepEqual(main.readProjectRecoveryCandidate(previousSelection), candidates[1]);
			assert.deepEqual(main.readProjectRecoveryCandidate(currentSelection), candidates[0]);
		}
	} finally { prepare.mock.restore(); }
	const queries = prepare.mock.calls.map(({ arguments: [sql] }) => String(sql));
	assert.deepEqual(queries.filter(sql => /FROM project_revisions/u.test(sql)).reduce((count, sql) => {
		if (sql.includes('MAX(project_revision)')) count.projects++;
		else if (sql.includes('project_revision IN')) count.selected++;
		else if (sql.includes('ORDER BY project_revision DESC')) count.history++;
		else if (sql.includes('SELECT document_json')) count.latest++;
		return count;
	}, { projects: 0, latest: 0, history: 0, selected: 0 }), { projects: 1, latest: 1, history: 1, selected: 1 });

	using database = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(appDataPath).databasePath);
	assert.deepEqual(listSoundscaperDesktopProjectRecoverySummaries(database), summary);
	const damaged = JSON.stringify({ ...current, title: 'Second moved! title' });
	assert.equal(Buffer.byteLength(damaged), Buffer.byteLength(second.document));
	database.prepare('UPDATE project_revisions SET document_json = ? WHERE project_id = ? AND project_revision = ?')
		.run(damaged, current.id, current.revision);
	const changedSummary = [{ id: current.id, title: 'Second moved! title', revision: 1 }];
	assert.deepEqual(main.listProjectRecoverySummaries(), changedSummary);
	const changed = main.readProjectRecoveryCandidate(currentSelection);
	assert.deepEqual(changed?.project, JSON.parse(damaged) as unknown);
	assert.match(changed?.diagnostic ?? '', /checksum changed/u);
	assert.deepEqual(main.readProjectRecoveryCandidates(original.id)[0], changed);
	assert.deepEqual(main.readProjectRecoveryCandidate(previousSelection)?.project, original);
	database.close();
	database.open();
	assert.deepEqual(listSoundscaperDesktopProjectRecoverySummaries(database), changedSummary);
});

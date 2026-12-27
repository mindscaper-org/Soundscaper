/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash, Hash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, StatementSync, type SQLInputValue } from 'node:sqlite';
import test from 'node:test';

import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import {
	listSoundscaperDesktopProjectRecoverySummaries, readSoundscaperDesktopProjectRecoveryCandidate,
	readSoundscaperDesktopProjectRecoveryCandidates,
} from '../desktop/soundscaper-project-recovery-reader.ts';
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
	const original = createSoundscaperProject({ id: 'real-native-recovery-project', title: 'First native title',
		metadata: { comments: 'opening dialogue guide '.repeat(8_192) } });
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
	const readAll = context.mock.method(StatementSync.prototype, 'all');
	const hashing = context.mock.method(Hash.prototype, 'update');
	const get: (this: StatementSync, ...args: SQLInputValue[]) => ReturnType<StatementSync['get']> = StatementSync.prototype.get;
	let titleDocumentBytes = 0;
	const observeTitleRead = context.mock.method(StatementSync.prototype, 'get', function (this: StatementSync, ...args: SQLInputValue[]) {
		const row = get.call(this, ...args);
		if (this.sourceSQL.startsWith('SELECT document_json FROM ') && typeof row?.document_json === 'string') {
			titleDocumentBytes += Buffer.byteLength(row.document_json);
		}
		return row;
	});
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
	} finally {
		prepare.mock.restore();
		readAll.mock.restore();
		hashing.mock.restore();
		observeTitleRead.mock.restore();
	}
	assert.equal(titleDocumentBytes, Buffer.byteLength(second.document), 'unchanged Recovery lists avoid rereading the retained document');
	assert.equal(readAll.mock.calls.filter(({ this: statement }) =>
		statement instanceof StatementSync && statement.sourceSQL.includes('ORDER BY project_revision DESC LIMIT ?')).length, 0);
	const hashedDocuments = [first.document, second.document].map(document => (
		hashing.mock.calls.filter(({ arguments: [text] }) => text === document).length
	));
	assert.deepEqual(hashedDocuments, [1, 1]);
	context.diagnostic(`${String(Buffer.byteLength(first.document) + Buffer.byteLength(second.document))} retained document bytes hashed across twelve Recovery inspections and selections`);
	const queries = prepare.mock.calls.map(({ arguments: [sql] }) => String(sql));
	assert.deepEqual(queries.filter(sql => /FROM project_revisions/u.test(sql)).reduce((count, sql) => {
		if (sql.includes('MAX(project_revision)')) count.projects++;
		else if (sql.includes('project_revision IN')) count.selected++;
		else if (sql.includes('ORDER BY project_revision DESC')) count.history++;
		else if (sql.includes('SELECT document_json')) count.latest++;
		return count;
	}, { projects: 0, latest: 0, history: 0, selected: 0 }), { projects: 1, latest: 1, history: 1, selected: 1 });
	Object.assign(main.listProjectRecoverySummaries()[0]!, { title: 'Caller-only title' });
	assert.deepEqual(main.listProjectRecoverySummaries(), summary);

	using database = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(appDataPath).databasePath);
	assert.deepEqual(listSoundscaperDesktopProjectRecoverySummaries(database), summary);
	const candidate = main.readProjectRecoveryCandidate(currentSelection);
	assert.ok(candidate?.project);
	Object.assign(candidate.project, { title: 'Caller-only candidate title' });
	assert.deepEqual(main.readProjectRecoveryCandidate(currentSelection)?.project, current);
	const replaceDigest = database.prepare('UPDATE project_revisions SET project_sha256 = ? WHERE project_id = ? AND project_revision = ?');
	replaceDigest.run('0'.repeat(64), current.id, current.revision);
	assert.match(main.readProjectRecoveryCandidate(currentSelection)?.diagnostic ?? '', /checksum changed/u);
	replaceDigest.run(second.project.sha256, current.id, current.revision);
	assert.equal(main.readProjectRecoveryCandidate(currentSelection)?.diagnostic, undefined);
	const damaged = JSON.stringify({ ...current, title: 'Second moved! title' });
	assert.equal(Buffer.byteLength(damaged), Buffer.byteLength(second.document));
	database.prepare('UPDATE project_revisions SET document_json = ? WHERE project_id = ? AND project_revision = ?')
		.run(damaged, current.id, current.revision);
	const changedSummary = [{ id: current.id, title: 'Second moved! title', revision: 1 }];
	assert.deepEqual(main.listProjectRecoverySummaries(), changedSummary);
	assert.deepEqual(listSoundscaperDesktopProjectRecoverySummaries(database), changedSummary);
	const updateFromSameConnection = database.prepare('UPDATE project_revisions SET document_json = ? WHERE project_id = ? AND project_revision = ?');
	database.exec('BEGIN IMMEDIATE');
	try {
		updateFromSameConnection.run(second.document, current.id, current.revision);
		assert.deepEqual(listSoundscaperDesktopProjectRecoverySummaries(database), summary);
	} finally { database.exec('ROLLBACK'); }
	assert.deepEqual(listSoundscaperDesktopProjectRecoverySummaries(database), changedSummary);
	updateFromSameConnection.run(second.document, current.id, current.revision);
	assert.deepEqual(listSoundscaperDesktopProjectRecoverySummaries(database), summary);
	updateFromSameConnection.run(damaged, current.id, current.revision);
	const changed = main.readProjectRecoveryCandidate(currentSelection);
	assert.deepEqual(changed?.project, JSON.parse(damaged) as unknown);
	assert.match(changed?.diagnostic ?? '', /checksum changed/u);
	assert.deepEqual(main.readProjectRecoveryCandidates(original.id)[0], changed);
	assert.deepEqual(main.readProjectRecoveryCandidate(previousSelection)?.project, original);
	database.close();
	database.open();
	assert.deepEqual(listSoundscaperDesktopProjectRecoverySummaries(database), changedSummary);

	const replaceDocument = database.prepare('UPDATE project_revisions SET document_json = ? WHERE project_id = ? AND project_revision = ?');
	const unreadable = `${damaged.slice(0, -1)}]`;
	assert.equal(Buffer.byteLength(unreadable), Buffer.byteLength(second.document));
	replaceDocument.run(unreadable, current.id, current.revision);
	const parse = JSON.parse;
	let malformedParses = 0;
	const observed = context.mock.method(JSON, 'parse', (value: string, reviver?: Parameters<typeof parse>[1]) => {
		if (value === unreadable) malformedParses += 1;
		return parse(value, reviver) as unknown;
	});
	try {
		for (let refresh = 0; refresh < 6; refresh++) {
			assert.deepEqual(main.listProjectRecoverySummaries(), [{ id: current.id, title: 'Damaged project', revision: 1 }]);
		}
	} finally { observed.mock.restore(); }
	const unavailable = main.readProjectRecoveryCandidate(currentSelection);
	assert.equal(unavailable?.project, null);
	assert.ok(unavailable?.diagnostic);
	replaceDocument.run(second.document, current.id, current.revision);
	assert.deepEqual(main.listProjectRecoverySummaries(), summary);
	assert.deepEqual(main.readProjectRecoveryCandidate(currentSelection)?.project, current);
	context.diagnostic(`${String(malformedParses)} parses of ${String(Buffer.byteLength(unreadable))} unchanged damaged document bytes`);
	assert.equal(malformedParses, 1);
});

test('native Recovery keeps oversized document bodies out of the SQLite result', () => {
	using database = new DatabaseSync(':memory:');
	database.exec('CREATE TABLE project_revisions (project_id TEXT, project_revision INTEGER, document_json TEXT, project_sha256 TEXT)');
	const previous = createSoundscaperProject({ id: 'large-recovery-project', title: 'Earlier recording' });
	const current = { ...previous, revision: 1, title: 'Current recording' };
	const oversized = JSON.stringify(current);
	const insert = database.prepare('INSERT INTO project_revisions VALUES (?, ?, ?, ?)');
	for (const project of [previous, current]) {
		const json = JSON.stringify(project);
		insert.run(project.id, project.revision, json, createHash('sha256').update(json).digest('hex'));
	}
	// Simulate the size using SQLite's byte-count probe so the ordinary test does not write a 256 MiB row.
	database.function('octet_length', { deterministic: true }, value => {
		assert.ok(typeof value === 'string');
		return value === oversized ? 256 * 1024 ** 2 + 1 : Buffer.byteLength(value);
	});
	const summaries = listSoundscaperDesktopProjectRecoverySummaries(database);
	assert.deepEqual(summaries, [{ id: current.id, revision: current.revision, title: 'Damaged project' }]);
	const [damaged, intact] = readSoundscaperDesktopProjectRecoveryCandidates(database, current.id);
	assert.equal(damaged?.project, null);
	assert.match(damaged?.diagnostic ?? '', /document exceeds its supported size/u);
	assert.deepEqual(intact?.project, previous);
	assert.deepEqual(readSoundscaperDesktopProjectRecoveryCandidate(database,
		{ projectId: current.id, revision: current.revision }, null), damaged);
	assert.deepEqual(readSoundscaperDesktopProjectRecoveryCandidate(database,
		{ projectId: previous.id, revision: previous.revision }, null), intact);
});

test('native Recovery does not retain titles beyond its summary cache budget', context => {
	using database = new DatabaseSync(':memory:');
	database.exec('CREATE TABLE project_revisions (project_id TEXT, project_revision INTEGER, document_json TEXT, project_sha256 TEXT)');
	const title = 'x'.repeat(4 * 1024 * 1024 + 1);
	const project = createSoundscaperProject({ id: 'large-recovery-title', title });
	const document = JSON.stringify(project);
	database.prepare('INSERT INTO project_revisions VALUES (?, ?, ?, ?)').run(
		project.id, project.revision, document, createHash('sha256').update(document).digest('hex'),
	);
	const get = context.mock.method(StatementSync.prototype, 'get');
	try {
		for (let refresh = 0; refresh < 2; refresh++) {
			assert.deepEqual(listSoundscaperDesktopProjectRecoverySummaries(database), [{ id: project.id, title, revision: 0 }]);
		}
	} finally { get.mock.restore(); }
	assert.equal(get.mock.calls.filter(({ this: statement }) =>
		statement instanceof StatementSync && statement.sourceSQL.startsWith('SELECT document_json FROM ')).length, 2);
});

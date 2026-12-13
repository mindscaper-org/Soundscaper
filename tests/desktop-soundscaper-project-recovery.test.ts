/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { initializeSoundscaperDesktopProjectLibraryDatabase } from '../desktop/soundscaper-project-library-database.ts';
import { readSoundscaperDesktopProjectRecoveryCandidates, listSoundscaperDesktopProjectRecoverySummaries } from '../desktop/soundscaper-project-recovery-reader.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { registerSoundscaperDesktopProjectLibraryMainIpc } from '../desktop/soundscaper-project-library-main-ipc.ts';
import {
	createSoundscaperDesktopProjectLibraryHandshake,
	createSoundscaperDesktopProjectLibraryPaths,
	DESKTOP_PROJECT_LIBRARY_DATABASE_VERSION,
} from '../desktop/soundscaper-project-library-contract.ts';
import { SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS } from '../desktop/soundscaper-project-library-main-channels.ts';
import { readSoundscaperDesktopProjectLibraryMetadataSnapshot } from '../desktop/soundscaper-project-library-publication-persistence.ts';
import { SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS } from '../src/soundscaper/desktop-project-recovery-bridge.ts';

test('desktop recovery reads retained SQLite snapshots independently of missing or corrupt project files', (context) => {
	const database = new DatabaseSync(':memory:');
	context.after(() => database.close());
	initializeSoundscaperDesktopProjectLibraryDatabase(database);
	const original = createSoundscaperProject({ id: 'native-recovery', title: 'Keep my work' });
	const good = JSON.stringify(original);
	const damaged = JSON.stringify({ ...original, revision: 1, tracks: 'broken' });
	const insert = database.prepare(`INSERT INTO project_revisions
		(project_id, project_revision, project_sha256, entry_id, relative_file, byte_length, document_json, published_at_ms)
		VALUES (?, ?, ?, ?, ?, ?, ?, 0)`);
	for (const [revision, document] of [good, damaged].entries()) {
		insert.run(original.id, revision, createHash('sha256').update(document).digest('hex'), `entry-${String(revision)}`,
			`nonexistent-${String(revision)}.json`, Buffer.byteLength(document), document);
	}
	const candidates = readSoundscaperDesktopProjectRecoveryCandidates(database, original.id);
	assert.deepEqual(candidates.map(({ revision }) => revision), [1, 0]);
	assert.equal((candidates[0]!.project as { tracks: unknown }).tracks, 'broken');
	assert.deepEqual(candidates[1]!.project, original);
	assert.deepEqual(listSoundscaperDesktopProjectRecoverySummaries(database), [{ id: original.id, title: original.title, revision: 1 }]);
	assert.equal(database.prepare('SELECT COUNT(*) AS count FROM project_revisions').get()?.count, 2);
	const current = readSoundscaperDesktopProjectRecoveryCandidates(database, original.id, {
		projectRevision: 1, sha256: createHash('sha256').update(damaged).digest('hex'),
	});
	assert.deepEqual(current.map(({ kind }) => kind), ['current', 'revision']);
});

test('desktop recovery reports a malformed latest JSON without hiding the earlier usable snapshot', (context) => {
	const database = new DatabaseSync(':memory:');
	context.after(() => database.close());
	initializeSoundscaperDesktopProjectLibraryDatabase(database);
	const original = createSoundscaperProject({ id: 'native-malformed' });
	const insert = database.prepare(`INSERT INTO project_revisions
		(project_id, project_revision, project_sha256, entry_id, relative_file, byte_length, document_json, published_at_ms)
		VALUES (?, ?, ?, ?, ?, ?, ?, 0)`);
	for (const [revision, document] of [JSON.stringify(original), '{broken'].entries()) {
		insert.run(original.id, revision, 'a'.repeat(64), `entry-${String(revision)}`, `missing-${String(revision)}.json`, document.length, document);
	}
	const candidates = readSoundscaperDesktopProjectRecoveryCandidates(database, original.id);
	assert.equal(candidates[0]!.project, null);
	assert.ok(candidates[0]!.diagnostic);
	assert.deepEqual(candidates[1]!.project, original);
	assert.ok(candidates[1]!.diagnostic?.includes('checksum'));
	assert.deepEqual(listSoundscaperDesktopProjectRecoverySummaries(database), [
		{ id: original.id, title: 'Damaged project', revision: 1 },
	]);
	assert.throws(() => readSoundscaperDesktopProjectRecoveryCandidates(database, ''));
});

test('desktop recovery lists only the latest document of each project and inspects every retained revision', context => {
	const database = new DatabaseSync(':memory:');
	context.after(() => database.close());
	initializeSoundscaperDesktopProjectLibraryDatabase(database);
	const insert = database.prepare(`INSERT INTO project_revisions
		(project_id, project_revision, project_sha256, entry_id, relative_file, byte_length, document_json, published_at_ms)
		VALUES (?, ?, ?, ?, ?, ?, ?, 0)`);
	const ids = ['interview-one', 'interview-two'];
	const documents = new Map<string, { id: string; title: string; revision: number }>();
	for (const id of ids) {
		const original = createSoundscaperProject({ id });
		for (const revision of [1, 2, 3]) {
			const title = `${id} cut ${String(revision)}`;
			const document = JSON.stringify({ ...original, title, revision });
			documents.set(document, { id, title, revision });
			insert.run(id, revision, createHash('sha256').update(document).digest('hex'), id,
				`${id}-${String(revision)}.json`, Buffer.byteLength(document), document);
		}
	}
	const parse = JSON.parse;
	const parsed: unknown[] = [];
	const observer = context.mock.method(JSON, 'parse', (document: string, reviver?: Parameters<typeof parse>[1]): unknown => {
		const summary = documents.get(document);
		if (summary) parsed.push(summary);
		return parse(document, reviver);
	});
	const latest = ids.map(id => ({ id, title: `${id} cut 3`, revision: 3 }));
	try {
		assert.deepEqual(listSoundscaperDesktopProjectRecoverySummaries(database), latest);
		assert.deepEqual(parsed, latest, 'listing should decode exactly one saved document per project');
	} finally { observer.mock.restore(); }
	const currentDocument = [...documents].find(([, { id, revision }]) => id === ids[0] && revision === 3)?.[0];
	assert.ok(currentDocument);
	const inspected = readSoundscaperDesktopProjectRecoveryCandidates(database, ids[0]!, {
		projectRevision: 3, sha256: createHash('sha256').update(currentDocument).digest('hex'),
	});
	assert.deepEqual(inspected.map(({ revision, kind, diagnostic }) => [revision, kind, diagnostic]), [
		[3, 'current', undefined], [2, 'revision', undefined], [1, 'revision', undefined],
	]);
});

test('read-only desktop recovery requires the admitted renderer owner and closes with its IPC registration', async (context) => {
	const { handshake, handlers, registration, owner } = await recoveryIpcFixture(context);
	assert.throws(() => handlers.get(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.list)!(owner), /handshake/iu);
	assert.throws(() => handlers.get(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.read)!(owner, 'absent'), /handshake/iu);
	const selected = handlers.get(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.readCandidate)!;
	const selection = { projectId: 'absent', revision: 0 };
	assert.throws(() => selected(owner, selection), /handshake/iu);
	await handlers.get(SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS.handshake)!(owner, handshake);
	assert.deepEqual(await handlers.get(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.list)!(owner), []);
	assert.deepEqual(await handlers.get(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.read)!(owner, 'absent'), []);
	assert.equal(selected(owner, selection), null);
	assert.throws(() => selected({}, selection), /handshake/iu);
	assert.throws(() => selected(owner, { ...selection, spill: true }), /unsupported field/u);
	assert.throws(() => selected(owner, { ...selection, revision: 1.5 }), /revision is invalid/u);
	assert.throws(() => selected(owner, { ...selection, projectId: '' }), /project identity is invalid/u);
	await registration.revokeOwner(owner);
	assert.throws(() => selected(owner, selection), /handshake/u);
	await registration.dispose();
	assert.equal(handlers.has(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.read), false);
	assert.equal(handlers.has(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.readCandidate), false);
	assert.equal(handlers.has(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.list), false);
});

test('one historical Recovery selection respects the same bounded revision order as inspection', async context => {
	const { main, appDataPath, handshake, handlers, owner } = await recoveryIpcFixture(context);
	await handlers.get(SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS.handshake)!(owner, handshake);
	const projectId = 'historical:selection';
	const project = createSoundscaperProject({ id: projectId, title: 'Recovery history' });
	using database = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(appDataPath).databasePath);
	const insert = database.prepare(`INSERT INTO project_revisions
		(project_id, project_revision, project_sha256, entry_id, relative_file, byte_length, document_json, published_at_ms)
		VALUES (?, ?, ?, ?, ?, ?, ?, 0)`);
	for (let index = 0; index < 34; index++) {
		const revision = 2 * index;
		const document = JSON.stringify({ ...project, revision });
		insert.run(projectId, revision, createHash('sha256').update(document).digest('hex'),
			`history-entry-${String(index)}`, `history-${String(index)}.json`, Buffer.byteLength(document), document);
	}
	const selected = handlers.get(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.readCandidate)!;
	const inspect = () => main.readProjectRecoveryCandidates(projectId);
	const select = (revision: number) => selected(owner, { projectId, revision });
	const candidates = inspect();
	assert.equal(candidates.length, 32);
	assert.equal(candidates.at(-1)?.revision, 4);
	assert.deepEqual(select(4), candidates.at(-1));
	assert.equal(select(2), null);
	assert.equal(select(5), null);
	const document = '{damaged';
	database.prepare('UPDATE project_revisions SET document_json = ? WHERE project_id = ? AND project_revision = 4')
		.run(document, projectId);
	const damaged = inspect().at(-1);
	assert.equal(damaged?.project, null);
	assert.ok(damaged.diagnostic);
	assert.deepEqual(select(4), damaged);
	await main.close();
	assert.throws(() => select(4), /main is closed/u);
});

test('desktop Recovery isolates SQLite revisions outside the exact selection range', async context => {
	const { main, appDataPath, handshake, handlers, owner } = await recoveryIpcFixture(context);
	await handlers.get(SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS.handshake)!(owner, handshake);
	using database = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(appDataPath).databasePath);
	const insert = database.prepare(`INSERT INTO project_revisions
		(project_id, project_revision, project_sha256, entry_id, relative_file, byte_length, document_json, published_at_ms)
		VALUES (?, ?, ?, ?, ?, ?, ?, 0)`);
	const project = createSoundscaperProject({ id: 'retained-bounded-history', title: 'Recovery history' });
	const unrelated = createSoundscaperProject({ id: 'healthy-project', title: 'Unrelated healthy project' });
	const highest = Number.MAX_SAFE_INTEGER;
	const beyond = BigInt(highest) + 1n;
	const retain = (source: typeof project, revision: number | bigint) => {
		const document = JSON.stringify({ ...source, revision: typeof revision === 'number' ? revision : null });
		const id = `${source.id}-${String(revision)}`;
		insert.run(source.id, revision, createHash('sha256').update(document).digest('hex'), id, `${id}.json`,
			Buffer.byteLength(document), document);
	};
	for (let index = 0; index < 34; index++) retain(project, 2 * index);
	retain(project, highest);
	retain(project, beyond);
	retain(project, beyond + 1n);
	retain(unrelated, 0);
	retain({ ...unrelated, id: 'damaged-only-project' }, beyond);
	const list = () => handlers.get(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.list)!(owner);
	const select = (revision: number) => handlers.get(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.readCandidate)!(owner, { projectId: project.id, revision });
	await context.test('lists the latest addressable snapshot beside unrelated healthy projects', () => {
		assert.deepEqual(list(), [
			{ id: unrelated.id, title: unrelated.title, revision: 0 },
			{ id: project.id, title: project.title, revision: highest },
		]);
	});
	await context.test('inspects the newest 32 exact revisions', () => {
		const candidates = main.readProjectRecoveryCandidates(project.id);
		assert.deepEqual(candidates.map(({ revision }) => revision), [highest, ...Array.from({ length: 31 }, (_, index) => 66 - 2 * index)]);
		assert.deepEqual(candidates[0]?.project, { ...project, revision: highest });
	});
	await context.test('selects the same history and retains unaddressable rows', () => {
		assert.ok(select(6), 'the newest 32 addressable snapshots include revision 6');
		assert.equal(select(4), null);
		assert.throws(() => select(Number(beyond)), /candidate revision is invalid/u);
		assert.equal(database.prepare('SELECT COUNT(*) AS count FROM project_revisions').get()?.count, 39);
	});
});

test('desktop Recovery inspects exact retained revisions when the catalog is damaged', async context => {
	const { main, appDataPath, handshake, handlers, owner } = await recoveryIpcFixture(context);
	await handlers.get(SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS.handshake)!(owner, handshake);
	const session = main.openSession(handshake);
	const original = createSoundscaperProject({ id: 'recovery-damaged-catalog', title: 'First saved title' });
	const updated = { ...original, revision: original.revision + 1, title: 'Latest saved title' };
	const initialId = '1'.repeat(48);
	const nextId = '2'.repeat(48);
	await session.beginPublication({ publicationId: initialId, expectedMetadataRevision: 0, expectedProject: null, project: original, bodies: [] });
	const first = await session.finishPublication({ publicationId: initialId });
	await session.beginPublication({
		publicationId: nextId, expectedMetadataRevision: first.metadataRevision, project: updated, bodies: [],
		expectedProject: { projectRevision: first.project.projectRevision, projectSha256: first.project.sha256 },
	});
	const latest = await session.finishPublication({ publicationId: nextId });
	const read = handlers.get(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.read)!;
	const inspect = () => read(owner, original.id);
	const selectLatest = () => handlers.get(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.readCandidate)!(owner,
		{ projectId: original.id, revision: updated.revision });
	const list = () => handlers.get(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.list)!(owner);
	const inspectable = [
		{ key: `desktop:${original.id}:${String(updated.revision)}`, kind: 'revision', revision: updated.revision, project: updated },
		{ key: `desktop:${original.id}:${String(original.revision)}`, kind: 'revision', revision: original.revision, project: original },
	];
	const healthy = [{ ...inspectable[0], kind: 'current' }, inspectable[1]];
	assert.deepEqual(inspect(), healthy);
	assert.deepEqual(selectLatest(), healthy[0]);
	const summaries = [{ id: original.id, title: updated.title, revision: updated.revision }];
	assert.deepEqual(list(), summaries);

	using database = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(appDataPath).databasePath);
	const { row } = readSoundscaperDesktopProjectLibraryMetadataSnapshot(database);
	const restore = database.prepare(`INSERT OR REPLACE INTO library_metadata (singleton, revision, json, digest, published_at_ms)
		VALUES (1, ?, ?, ?, ?)`);
	const setDigest = database.prepare('UPDATE library_metadata SET digest = ?');
	const badDigest = '0'.repeat(64);
	const invalidJson = '{broken';
	const corruptions = [
		{ damage: () => setDigest.run(badDigest), error: /digest and revision integrity/u },
		{ damage: () => database.prepare('UPDATE library_metadata SET json = ?, digest = ?')
			.run(invalidJson, createHash('sha256').update(invalidJson).digest('hex')), error: /metadata is not valid JSON/u },
		{ damage: () => database.exec('DELETE FROM library_metadata'), error: /metadata row is missing/u },
	];
	for (const { damage, error } of corruptions) {
		damage();
		try {
			await assert.rejects(session.readProjectBundle(original.id), error);
			assert.deepEqual(list(), summaries);
			assert.throws(() => read({}, original.id), /handshake/u);
			assert.throws(() => read(owner, ''), /project identity is invalid/u);
			assert.deepEqual(inspect(), inspectable);
			assert.deepEqual(selectLatest(), inspectable[0]);
		} finally {
			restore.run(row.revision, row.json, row.digest, row.publishedAtMs);
		}
	}
	const writeDocument = database.prepare('UPDATE project_revisions SET document_json = ? WHERE project_id = ? AND project_revision = ?');
	const changedTitle = 'Forged saved title';
	const changedDocument = latest.document.replace(updated.title, changedTitle);
	assert.notEqual(changedDocument, latest.document);
	assert.equal(Buffer.byteLength(changedDocument), Buffer.byteLength(latest.document));
	setDigest.run(badDigest);
	writeDocument.run(changedDocument, updated.id, updated.revision);
	try {
		assert.deepEqual(inspect(), [{
			...inspectable[0], project: { ...updated, title: changedTitle },
			diagnostic: 'The stored document checksum changed; review the repaired copy.',
		}, inspectable[1]]);
	} finally {
		writeDocument.run(latest.document, updated.id, updated.revision);
		restore.run(row.revision, row.json, row.digest, row.publishedAtMs);
	}
	assert.deepEqual(inspect(), healthy);
	assert.deepEqual(selectLatest(), healthy[0]);
	assert.deepEqual(await session.readProjectBundle(original.id), latest);

	database.exec(`PRAGMA user_version = ${String(DESKTOP_PROJECT_LIBRARY_DATABASE_VERSION + 1)}`);
	try {
		assert.throws(inspect, /database identity is invalid/u);
		assert.throws(selectLatest, /database identity is invalid/u);
	}
	finally { database.exec(`PRAGMA user_version = ${String(DESKTOP_PROJECT_LIBRARY_DATABASE_VERSION)}`); }
	database.exec('ALTER TABLE library_metadata RENAME TO unavailable_catalog');
	try { assert.throws(inspect, /no such table/u); }
	finally { database.exec('ALTER TABLE unavailable_catalog RENAME TO library_metadata'); }
});

test('desktop Recovery keeps a saved document with its own project and revision', async context => {
	const { appDataPath, main, handshake, handlers, owner } = await recoveryIpcFixture(context);
	await handlers.get(SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS.handshake)!(owner, handshake);
	const session = main.openSession(handshake);
	const original = createSoundscaperProject({ id: 'recovery-owned-a', title: 'The original project' });
	const other = createSoundscaperProject({ id: 'recovery-owned-b', title: 'The separate project', revision: 1 });
	const updated = { ...original, revision: 1, title: 'The latest project' };
	await session.beginPublication({ publicationId: '1'.repeat(48), expectedMetadataRevision: 0, expectedProject: null, project: original, bodies: [] });
	const first = await session.finishPublication({ publicationId: '1'.repeat(48) });
	await session.beginPublication({ publicationId: '2'.repeat(48), expectedMetadataRevision: first.metadataRevision,
		expectedProject: { projectRevision: first.project.projectRevision, projectSha256: first.project.sha256 }, project: updated, bodies: [] });
	const latest = await session.finishPublication({ publicationId: '2'.repeat(48) });
	await session.beginPublication({ publicationId: '3'.repeat(48), expectedMetadataRevision: latest.metadataRevision, expectedProject: null, project: other, bodies: [] });
	const different = await session.finishPublication({ publicationId: '3'.repeat(48) });
	const selection = { projectId: original.id, revision: updated.revision };
	const select = () => handlers.get(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.readCandidate)!(owner, selection);
	const summary = () => main.listProjectRecoverySummaries().find(({ id }) => id === original.id);
	const healthy = select();
	assert.deepEqual(summary(), { id: original.id, title: updated.title, revision: updated.revision });
	using database = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(appDataPath).databasePath);
	const replace = database.prepare(`UPDATE project_revisions SET document_json = ?, project_sha256 = ?, byte_length = ?
		WHERE project_id = ? AND project_revision = ?`);
	for (const [misplaced, mismatch] of [[different, /different project/u], [first, /different revision/u]] as const) {
		replace.run(misplaced.document, misplaced.project.sha256, misplaced.project.byteLength, original.id, updated.revision);
		const rejected = main.readProjectRecoveryCandidate(selection);
		assert.equal(rejected?.project, null);
		assert.match(rejected?.diagnostic ?? '', mismatch);
		assert.deepEqual(select(), rejected);
		assert.deepEqual(main.readProjectRecoveryCandidates(original.id).map(({ project }) => project), [null, original]);
		assert.deepEqual(summary(), { id: original.id, title: 'Damaged project', revision: updated.revision });
	}
	const incomplete = { ...updated, id: '', revision: null };
	const incompleteDocument = JSON.stringify(incomplete);
	replace.run(incompleteDocument, latest.project.sha256, Buffer.byteLength(incompleteDocument), original.id, updated.revision);
	const repairable = main.readProjectRecoveryCandidate(selection);
	assert.deepEqual(repairable?.project, incomplete);
	assert.match(repairable?.diagnostic ?? '', /checksum changed/u);
	assert.deepEqual(select(), repairable);
	const divergent = { ...updated, title: 'The copied project' };
	const divergentDocument = JSON.stringify(divergent);
	const divergentDigest = createHash('sha256').update(divergentDocument).digest('hex');
	assert.equal(Buffer.byteLength(divergentDocument), latest.project.byteLength);
	replace.run(divergentDocument, divergentDigest, latest.project.byteLength, original.id, updated.revision);
	await assert.rejects(session.readProjectBundle(original.id), /current project revision is missing or inconsistent/u);
	const mismatch = main.readProjectRecoveryCandidate(selection);
	assert.equal(mismatch?.kind, 'current');
	assert.deepEqual(mismatch?.project, divergent);
	assert.ok(mismatch?.diagnostic);
	assert.match(mismatch.diagnostic, /current catalog checksum/u);
	assert.deepEqual(select(), mismatch);
	assert.deepEqual(main.readProjectRecoveryCandidates(original.id).map(({ diagnostic }) => diagnostic), [
		mismatch.diagnostic, undefined,
	]);
	replace.run(latest.document, latest.project.sha256, latest.project.byteLength, original.id, updated.revision);
	assert.deepEqual(select(), healthy);
	assert.deepEqual(summary(), { id: original.id, title: updated.title, revision: updated.revision });
	const nextRevision = updated.revision + 1;
	database.prepare(`INSERT INTO project_revisions
		(project_id, project_revision, project_sha256, entry_id, relative_file, byte_length, document_json, published_at_ms)
		VALUES (?, ?, ?, ?, ?, ?, ?, 0)`).run(original.id, nextRevision, latest.project.sha256,
		latest.project.id, 'misplaced-catalog-revision.json', latest.project.byteLength, latest.document);
	assert.deepEqual(summary(), { id: original.id, title: 'Damaged project', revision: nextRevision });
	assert.deepEqual(await session.readProjectBundle(original.id), { ...latest, metadataRevision: different.metadataRevision });
	assert.deepEqual(await session.readProjectBundle(other.id), different);
});

test('desktop Recovery lists healthy and addressable damaged projects beside unaddressable keys', async context => {
	const { main, appDataPath, handshake, handlers, owner } = await recoveryIpcFixture(context);
	await handlers.get(SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS.handshake)!(owner, handshake);
	const session = main.openSession(handshake);
	const healthy = createSoundscaperProject({ id: 'healthy-native-recovery', title: 'Untouched valid project' });
	const publicationId = 'c'.repeat(48);
	await session.beginPublication({ publicationId, expectedMetadataRevision: 0, expectedProject: null, project: healthy, bodies: [] });
	const saved = await session.finishPublication({ publicationId });
	const list = handlers.get(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.list)!;
	const read = handlers.get(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.read)!;
	const healthySummary = { id: healthy.id, title: healthy.title, revision: healthy.revision };
	assert.deepEqual(list(owner), [healthySummary]);
	const healthyRevision = read(owner, healthy.id);
	assert.deepEqual(healthyRevision, [{ key: `desktop:${healthy.id}:${String(healthy.revision)}`,
		kind: 'current', revision: healthy.revision, project: healthy }]);

	using database = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(appDataPath).databasePath);
	const insert = database.prepare(`INSERT INTO project_revisions
		(project_id, project_revision, project_sha256, entry_id, relative_file, byte_length, document_json, published_at_ms)
		VALUES (?, 0, ?, ?, ?, ?, ?, 0)`);
	const damaged = 'addressable-damaged-recovery';
	const broken = '{broken';
	insert.run(damaged, '0'.repeat(64), 'addressable-1', 'addressable.json', broken.length, broken);
	const expected = [{ id: damaged, title: 'Damaged project', revision: 0 }, healthySummary];
	assert.deepEqual(list(owner), expected);
	const damagedRevision = main.readProjectRecoveryCandidates(damaged);
	assert.equal(damagedRevision[0]?.project, null);
	assert.ok(damagedRevision[0]?.diagnostic);

	const unreadableKeys = ['\u2003', 'é'.repeat(2_049)];
	for (const [index, key] of unreadableKeys.entries()) {
		insert.run(key, saved.project.sha256, `bad-entry-${String(index)}`, `unaddressable-${String(index)}.json`,
			saved.project.byteLength, saved.document);
		assert.throws(() => read(owner, key), /project identity is invalid/u);
	}
	const retained = database.prepare('SELECT * FROM project_revisions ORDER BY project_id, project_revision');
	const before = retained.all();
	assert.throws(() => list({}), /handshake/u);
	assert.deepEqual(list(owner), expected);
	assert.deepEqual(read(owner, damaged), damagedRevision);
	assert.deepEqual(read(owner, healthy.id), healthyRevision);
	assert.deepEqual(await session.readProjectBundle(healthy.id), saved);
	assert.deepEqual(retained.all(), before);
});

test('desktop Recovery bounds the list by addressable summaries and stops before another document', context => {
	using database = new DatabaseSync(':memory:');
	initializeSoundscaperDesktopProjectLibraryDatabase(database);
	const limit = 4_096;
	const document = JSON.stringify({ title: 'Retained project' });
	const insert = database.prepare(`INSERT INTO project_revisions
		(project_id, project_revision, project_sha256, entry_id, relative_file, byte_length, document_json, published_at_ms)
		VALUES (?, 0, ?, ?, ?, ?, ?, 0)`);
	const sha256 = createHash('sha256').update(document).digest('hex');
	const ids = Array.from({ length: limit + 1 }, (_, index) => `retained-${String(index).padStart(4, '0')}`);
	const inaccessible = ['', ' ', '\u2003'];
	for (const [index, id] of [...inaccessible, ...ids].entries()) {
		insert.run(id, sha256, `entry-${String(index)}`, `file-${String(index)}.json`, Buffer.byteLength(document), document);
	}
	const parse = context.mock.method(JSON, 'parse');
	const summaries = listSoundscaperDesktopProjectRecoverySummaries(database);
	assert.deepEqual(summaries.map(({ id }) => id), ids.slice(0, limit));
	assert.ok(summaries.every(({ title, revision }) => title === 'Retained project' && revision === 0));
	assert.equal(parse.mock.calls.filter(({ arguments: [text] }) => text === document).length, limit);
	assert.equal(database.prepare('SELECT COUNT(*) AS count FROM project_revisions').get()?.count, limit + inaccessible.length + 1);
});

test('desktop Recovery reuses titles only for exact latest saved documents', async context => {
	const { main, appDataPath, handshake, handlers, owner } = await recoveryIpcFixture(context);
	await handlers.get(SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS.handshake)!(owner, handshake);
	const session = main.openSession(handshake);
	const saved = [];
	let metadataRevision = 0;
	for (let index = 0; index < 8; index++) {
		const project = createSoundscaperProject({
			id: `retained-studio-${String(index)}`, title: `Saved title ${String(index)}`,
			metadata: { comments: '音形.wav · '.repeat(8_192) },
		});
		const publicationId = index.toString(16).padStart(48, 'a');
		await session.beginPublication({ publicationId, expectedMetadataRevision: metadataRevision, expectedProject: null, project, bodies: [] });
		const bundle = await session.finishPublication({ publicationId });
		metadataRevision = bundle.metadataRevision;
		saved.push(bundle);
	}
	const list = () => handlers.get(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.list)!(owner);
	const expected = saved.map(({ project }) => ({ id: project.projectId, title: project.name, revision: project.projectRevision }));
	assert.deepEqual(list(), expected);
	const documents = new Set(saved.map(({ document }) => document));
	let warmParsedBytes = 0;
	const parse = JSON.parse;
	const observe = context.mock.method(JSON, 'parse', (text: string, reviver?: Parameters<typeof parse>[1]): unknown => {
		if (documents.has(text)) warmParsedBytes += Buffer.byteLength(text);
		return parse(text, reviver) as unknown;
	});
	try {
		for (let refresh = 0; refresh < 6; refresh++) assert.deepEqual(list(), expected);
	} finally { observe.mock.restore(); }

	using database = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(appDataPath).databasePath);
	const write = database.prepare('UPDATE project_revisions SET document_json = ? WHERE project_id = ? AND project_revision = ?');
	const first = saved[0]!;
	const changed = first.document.replace('Saved title 0', 'Fixed title 0');
	assert.notEqual(changed, first.document);
	assert.equal(Buffer.byteLength(changed), Buffer.byteLength(first.document));
	const firstSummary = expected[0]!;
	write.run(changed, firstSummary.id, firstSummary.revision);
	assert.deepEqual(list(), [{ ...firstSummary, title: 'Fixed title 0' }, ...expected.slice(1)]);
	const broken = `[${changed.slice(1)}`;
	assert.equal(Buffer.byteLength(broken), Buffer.byteLength(first.document));
	write.run(broken, firstSummary.id, firstSummary.revision);
	assert.deepEqual(list(), [{ ...firstSummary, title: 'Damaged project' }, ...expected.slice(1)]);
	assert.equal(main.readProjectRecoveryCandidate({ projectId: firstSummary.id, revision: firstSummary.revision })?.project, null);
	write.run(first.document, firstSummary.id, firstSummary.revision);
	assert.deepEqual(list(), expected);
	assert.equal(warmParsedBytes, 0, 'unchanged retained documents must not be parsed again just to display a title');
});

async function recoveryIpcFixture(context: TestContext) {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-recovery-ipc-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, owner: { product: 'soundscaper', processId: 919, instanceId: 'recovery-ipc' },
		onLeaseLost: () => undefined, testControl: null,
	}).catch(async (error: unknown) => {
		await rm(appDataPath, { recursive: true, force: true });
		throw error;
	});
	const handlers = new Map<string, (event: unknown, request?: unknown) => unknown>();
	const owner = {};
	const registration = registerSoundscaperDesktopProjectLibraryMainIpc({
		main, ownerFor: (event: unknown) => event,
		handle: (channel: string, handler: (event: unknown, request?: unknown) => unknown) => { handlers.set(channel, handler); },
		removeHandler: (channel: string) => { handlers.delete(channel); },
	});
	context.after(async () => {
		try { await registration.dispose(); }
		finally {
			try { await main.close(); }
			finally { await rm(appDataPath, { recursive: true, force: true }); }
		}
	});
	return { main, appDataPath, handshake, handlers, registration, owner };
}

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
	const current = readSoundscaperDesktopProjectRecoveryCandidates(database, original.id, 1);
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
	const inspected = readSoundscaperDesktopProjectRecoveryCandidates(database, ids[0]!, 3);
	assert.deepEqual(inspected.map(({ revision, kind, diagnostic }) => [revision, kind, diagnostic]), [
		[3, 'current', undefined], [2, 'revision', undefined], [1, 'revision', undefined],
	]);
});

test('read-only desktop recovery requires the admitted renderer owner and closes with its IPC registration', async (context) => {
	const { handshake, handlers, registration, owner } = await recoveryIpcFixture(context);
	assert.throws(() => handlers.get(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.list)!(owner), /handshake/iu);
	assert.throws(() => handlers.get(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.read)!(owner, 'absent'), /handshake/iu);
	await handlers.get(SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS.handshake)!(owner, handshake);
	assert.deepEqual(await handlers.get(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.list)!(owner), []);
	assert.deepEqual(await handlers.get(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.read)!(owner, 'absent'), []);
	await registration.dispose();
	assert.equal(handlers.has(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.read), false);
	assert.equal(handlers.has(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.list), false);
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
	const list = () => handlers.get(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.list)!(owner);
	const inspectable = [
		{ key: `desktop:${original.id}:${String(updated.revision)}`, kind: 'revision', revision: updated.revision, project: updated },
		{ key: `desktop:${original.id}:${String(original.revision)}`, kind: 'revision', revision: original.revision, project: original },
	];
	const healthy = [{ ...inspectable[0], kind: 'current' }, inspectable[1]];
	assert.deepEqual(inspect(), healthy);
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
	assert.deepEqual(await session.readProjectBundle(original.id), latest);

	database.exec(`PRAGMA user_version = ${String(DESKTOP_PROJECT_LIBRARY_DATABASE_VERSION + 1)}`);
	try { assert.throws(inspect, /database identity is invalid/u); }
	finally { database.exec(`PRAGMA user_version = ${String(DESKTOP_PROJECT_LIBRARY_DATABASE_VERSION)}`); }
	database.exec('ALTER TABLE library_metadata RENAME TO unavailable_catalog');
	try { assert.throws(inspect, /no such table/u); }
	finally { database.exec('ALTER TABLE unavailable_catalog RENAME TO library_metadata'); }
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

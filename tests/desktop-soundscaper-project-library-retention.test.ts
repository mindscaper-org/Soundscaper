/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import filesystem, { access, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { DatabaseSync, StatementSync, type SQLInputValue } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import {
	createSoundscaperDesktopProjectLibraryHandshake,
	createSoundscaperDesktopProjectLibraryPaths,
} from '../desktop/soundscaper-project-library-contract.ts';
import {
	initializeSoundscaperDesktopProjectLibraryDatabase,
} from '../desktop/soundscaper-project-library-database.ts';
import {
	freezeRelativeFileForSoundscaperDesktopLibraryBinding,
} from '../desktop/soundscaper-project-library-media-binding.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import {
	reclaimSoundscaperDesktopProjectLibraryStorage,
	selectSoundscaperDesktopProjectLibraryCurrentMedia,
} from '../desktop/soundscaper-project-library-retention.ts';
import {
	validateSoundscaperDesktopLibraryMetadata,
	type SoundscaperDesktopLibraryMedia,
	type SoundscaperDesktopLibraryProject,
} from '../desktop/soundscaper-project-library-metadata.ts';
import type { SoundscaperDesktopProjectLibraryTransferBundle } from '../desktop/soundscaper-project-library-transfer-contract.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

test('native Save and reopen reuse retention queries on each live connection', async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-retained-root-queries-'));
	context.after(() => rm(appDataPath, { recursive: true, force: true }));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const start = () => SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, onLeaseLost: () => undefined, testControl: null,
		owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-retained-root-queries' },
	});
	const prepare = context.mock.method(DatabaseSync.prototype, 'prepare');
	const preparationCounts = () => {
		const sql = prepare.mock.calls.map(({ arguments: [query] }) => query.trim());
		return [
			sql.filter(query => query.includes('UNION ALL SELECT previous_json, previous_digest')).length,
			sql.filter(query => query.includes('bodies_json AS bodiesJson') && query.includes("FROM publication_journal WHERE state = 'complete'")).length,
			sql.filter(query => query.endsWith('FROM project_revision_bodies') && query.includes('project_id AS projectId')).length,
			sql.filter(query => query.includes('FROM json_each(?) AS expected')).length,
			sql.filter(query => query.includes('published_at_ms AS publishedAtMs') && query.endsWith('FROM project_revisions')).length,
			sql.filter(query => query.includes('published_at_ms AS publishedAtMs') && query.includes('FROM managed_bodies')).length,
			sql.filter(query => query.endsWith('FROM storage_reclamation ORDER BY relative_file')).length,
		];
	};
	let project = createSoundscaperProject({ id: 'retained-root-query-save', title: 'Untitled', metadata: { comments: '音形.wav · '.repeat(2_048) } });
	let saved: Readonly<SoundscaperDesktopProjectLibraryTransferBundle> | null = null;
	const main = await start();
	try {
		const session = main.openSession(handshake);
		const companion = createSoundscaperProject({ id: 'retained-root-companion', title: 'Companion' });
		const companionPublication = 'a'.repeat(48);
		await session.beginPublication({ publicationId: companionPublication, expectedMetadataRevision: 0,
			expectedProject: null, project: companion, bodies: [] });
		const retained = await session.finishPublication({ publicationId: companionPublication });
		for (let index = 1; index <= 8; index += 1) {
			if (saved) project = applySoundscaperProjectCommand(project, { type: 'project/rename', title: `Programme ${index}` });
			const publicationId = index.toString(16).repeat(48);
			await session.beginPublication({ publicationId, expectedMetadataRevision: saved?.metadataRevision ?? retained.metadataRevision,
				expectedProject: saved ? { projectRevision: saved.project.projectRevision, projectSha256: saved.project.sha256 } : null,
				project, bodies: [] });
			saved = await session.finishPublication({ publicationId });
		}
		assert.ok(saved);
		assert.equal(saved.project.name, 'Programme 8');
		assert.equal(saved.project.projectRevision, 7);
		assert.deepEqual(await main.openSession(handshake).readProjectBundle(project.id), saved);
		assert.deepEqual((await session.readProjectBundle(companion.id))?.project, retained.project);
		const { projectsRoot } = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
		assert.equal(await readFile(join(projectsRoot, saved.project.metadataFile), 'utf8'), saved.document);
		assert.deepEqual(preparationCounts(), [1, 1, 1, 1, 1, 1, 1]);
	} finally { await main.close(); }
	const reopened = await start();
	try {
		assert.deepEqual(await reopened.openSession(handshake).readProjectBundle(project.id), saved);
		assert.deepEqual(preparationCounts(), [2, 2, 2, 1, 2, 2, 2]);
	} finally { await reopened.close(); }
});

test('native reclamation reads fresh ownership after reopening the same SQLite handle', async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-retained-root-reopen-'));
	context.after(() => rm(appDataPath, { recursive: true, force: true }));
	const paths = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
	using database = new DatabaseSync(join(appDataPath, 'retained-roots.sqlite'));
	initializeSoundscaperDesktopProjectLibraryDatabase(database);
	const project = projectRow('live-entry', 'live-project', 'f'.repeat(64));
	const body = mediaRow('f', '1');
	insertRevision(database, project, body);
	await writeManagedFile(paths.projectsRoot, project.metadataFile);
	await writeManagedFile(paths.managedMediaRoot, body.relativeFile);
	installMetadata(database, metadata(1, [project], [body]));
	assert.deepEqual(await reclaimSoundscaperDesktopProjectLibraryStorage(database, paths), { projectFiles: 0, mediaFiles: 0 });
	database.close();
	database.open();
	installMetadata(database, metadata(2, [], []));
	assert.deepEqual(await reclaimSoundscaperDesktopProjectLibraryStorage(database, paths), { projectFiles: 1, mediaFiles: 1 });
	await assert.rejects(access(join(paths.projectsRoot, project.metadataFile)), { code: 'ENOENT' });
	await assert.rejects(access(join(paths.managedMediaRoot, body.relativeFile)), { code: 'ENOENT' });
});

test('Soundscaper reclamation retains journal snapshots then removes unreferenced revisions and PCM', async (context) => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-retention-'));
	const paths = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
	const database = new DatabaseSync(':memory:');
	context.after(async () => {
		database.close();
		await rm(appDataPath, { recursive: true, force: true });
	});
	initializeSoundscaperDesktopProjectLibraryDatabase(database);
	await Promise.all([
		mkdir(paths.projectsRoot, { recursive: true }),
		mkdir(paths.managedMediaRoot, { recursive: true }),
	]);
	const currentProject = projectRow('current01', 'current-project', '1'.repeat(64));
	const staleProject = projectRow('stale000', 'stale-project', '2'.repeat(64));
	const currentMedia = mediaRow('a', '3');
	const staleMedia = mediaRow('b', '4');
	insertRevision(database, currentProject, currentMedia);
	insertRevision(database, staleProject, staleMedia);
	await Promise.all([
		writeManagedFile(paths.projectsRoot, currentProject.metadataFile),
		writeManagedFile(paths.projectsRoot, staleProject.metadataFile),
		writeManagedFile(paths.managedMediaRoot, currentMedia.relativeFile),
		writeManagedFile(paths.managedMediaRoot, staleMedia.relativeFile),
	]);
	const previous = metadata(1, [currentProject, staleProject], [currentMedia, staleMedia]);
	const current = metadata(2, [currentProject], [currentMedia]);
	installMetadata(database, current);
	insertCompletedJournal(database, previous, current, staleProject, staleMedia);

	assert.deepEqual(
		selectSoundscaperDesktopProjectLibraryCurrentMedia(database, current),
		[currentMedia],
	);
	assert.deepEqual(
		selectSoundscaperDesktopProjectLibraryCurrentMedia(database, current, currentProject.projectId),
		[],
	);
	assert.deepEqual(await reclaimSoundscaperDesktopProjectLibraryStorage(database, paths), {
		projectFiles: 0,
		mediaFiles: 0,
	});

	// With the complete journal no longer retaining its own project, only its pending
	// previous snapshot can keep the older revision and media reachable.
	database.exec("UPDATE publication_journal SET state = 'materialized', completed_at_ms = NULL");
	const currentJson = JSON.stringify(current);
	const parse = JSON.parse;
	let currentParses = 0;
	const observer = context.mock.method(JSON, 'parse', (value: string, reviver?: Parameters<typeof parse>[1]): unknown => {
		if (value === currentJson) currentParses++;
		return parse(value, reviver);
	});
	try {
		assert.deepEqual(await reclaimSoundscaperDesktopProjectLibraryStorage(database, paths), { projectFiles: 0, mediaFiles: 0 });
		assert.equal(currentParses, 1, 'the pending next snapshot still validates independently of the exact current row');
	} finally { observer.mock.restore(); }
	const digest = database.prepare('UPDATE publication_journal SET next_metadata_digest = ?');
	digest.run('0'.repeat(64));
	await assert.rejects(reclaimSoundscaperDesktopProjectLibraryStorage(database, paths, () => undefined), /retained metadata journal integrity/u);
	digest.run(createHash('sha256').update(currentJson).digest('hex'));
	database.exec('UPDATE library_metadata SET revision = 3');
	await assert.rejects(reclaimSoundscaperDesktopProjectLibraryStorage(database, paths, () => undefined), /digest and revision integrity/u);
	database.exec('UPDATE library_metadata SET revision = 2');

	await access(join(paths.projectsRoot, staleProject.metadataFile));
	await access(join(paths.managedMediaRoot, staleMedia.relativeFile));

	database.exec('DELETE FROM publication_journal');
	assert.deepEqual(await reclaimSoundscaperDesktopProjectLibraryStorage(database, paths), {
		projectFiles: 1,
		mediaFiles: 1,
	});
	assert.equal(database.prepare(
		'SELECT count(*) AS count FROM project_revisions WHERE project_id = ?',
	).get(staleProject.projectId)?.count, 0);
	assert.equal(database.prepare(
		'SELECT count(*) AS count FROM managed_bodies WHERE body_id = ?',
	).get(staleMedia.id)?.count, 0);
	await assert.rejects(access(join(paths.projectsRoot, staleProject.metadataFile)), { code: 'ENOENT' });
	await assert.rejects(access(join(paths.managedMediaRoot, staleMedia.relativeFile)), { code: 'ENOENT' });
	await access(join(paths.projectsRoot, currentProject.metadataFile));
	await access(join(paths.managedMediaRoot, currentMedia.relativeFile));
});

test('Soundscaper reclamation reports and preserves a refused target', async (context) => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-retention-refusal-'));
	const paths = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
	const database = new DatabaseSync(':memory:');
	context.after(async () => {
		database.close();
		await rm(appDataPath, { recursive: true, force: true });
	});
	initializeSoundscaperDesktopProjectLibraryDatabase(database);
	const target = join(paths.projectsRoot, 'not-a-file');
	await mkdir(target, { recursive: true });
	database.prepare(`
		INSERT INTO storage_reclamation (relative_file, role, created_at_ms)
		VALUES ('projects/not-a-file', 'project', 0)
	`).run();
	const reported: unknown[] = [];
	await assert.rejects(
		reclaimSoundscaperDesktopProjectLibraryStorage(database, paths,
			(error: unknown) => { reported.push(error); }),
		/not a regular file/iu,
	);
	assert.equal(reported.length, 1);
	assert.equal(database.prepare('SELECT count(*) AS count FROM storage_reclamation').get()?.count, 1);
});

test('Soundscaper reclamation batches ownership lookup and file inspection and reuses deletion statements', async (context) => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-retention-batch-'));
	const paths = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
	const database = new DatabaseSync(':memory:');
	context.after(async () => {
		database.close();
		await rm(appDataPath, { recursive: true, force: true });
	});
	initializeSoundscaperDesktopProjectLibraryDatabase(database);
	const retained = ['c', 'd', 'e', 'f'].map(digit => [
		projectRow(`live-entry-${digit}`, `live-project-${digit}`, digit.repeat(64)), mediaRow(digit, '1'),
	] as const);
	const retired = Array.from({ length: 12 }, (_, index) => {
		const digit = index.toString(16);
		return [projectRow(`retired-${index}`, `retired-project-${index}`, digit.repeat(64)), mediaRow(digit, '2')] as const;
	});
	for (const [project, body] of [...retained, ...retired]) {
		insertRevision(database, project, body);
		await writeManagedFile(paths.projectsRoot, project.metadataFile);
		await writeManagedFile(paths.managedMediaRoot, body.relativeFile);
	}
	installMetadata(database, metadata(1, retained.map(([project]) => project), retained.map(([, body]) => body)));
	const prepare = context.mock.method(database, 'prepare');
	const all: (this: StatementSync, ...args: SQLInputValue[]) => ReturnType<StatementSync['all']> = StatementSync.prototype.all;
	let bufferedRows = 0;
	let bufferedOwnership = 0;
	const transfers = context.mock.method(StatementSync.prototype, 'all', function (this: StatementSync, ...args: SQLInputValue[]) {
		const rows = all.call(this, ...args);
		if (this.sourceSQL.includes('published_at_ms AS publishedAtMs')
			&& /FROM (?:project_revisions|managed_bodies)\b/u.test(this.sourceSQL)) bufferedRows += rows.length;
		if (this.sourceSQL.includes('body_id AS bodyId')
			&& /FROM project_revision_bodies\s*$/u.test(this.sourceSQL)) bufferedOwnership += rows.length;
		return rows;
	});
	const stat = lstat;
	let inspections = 0;
	let activeInspections = 0;
	let peakInspections = 0;
	const probe = context.mock.method(filesystem, 'lstat', async (...args: Parameters<typeof stat>) => {
		if (args[0] !== paths.libraryRoot) return stat(...args);
		inspections++;
		activeInspections++;
		peakInspections = Math.max(peakInspections, activeInspections);
		try { return await stat(...args); }
		finally { activeInspections--; }
	});
	syncBuiltinESMExports();
	try {
		assert.deepEqual(await reclaimSoundscaperDesktopProjectLibraryStorage(database, paths), {
			projectFiles: retired.length, mediaFiles: retired.length,
		});
	} finally { probe.mock.restore(); syncBuiltinESMExports(); transfers.mock.restore(); }
	const statements = prepare.mock.calls.map(({ arguments: [sql] }) => String(sql));
	prepare.mock.restore();
	for (const [project, body] of retired) {
		await assert.rejects(access(join(paths.projectsRoot, project.metadataFile)), { code: 'ENOENT' });
		await assert.rejects(access(join(paths.managedMediaRoot, body.relativeFile)), { code: 'ENOENT' });
	}
	for (const [project, body] of retained) {
		await access(join(paths.projectsRoot, project.metadataFile));
		await access(join(paths.managedMediaRoot, body.relativeFile));
	}
	assert.equal(database.prepare('SELECT count(*) AS count FROM managed_bodies').get()?.count, retained.length);
	assert.ok(statements.filter(sql => /SELECT\s.*FROM project_revision_bodies/su.test(sql)).length <= 2);
	for (const table of ['project_revisions', 'project_revision_bodies', 'managed_bodies']) {
		assert.equal(statements.filter(sql => sql.includes(`DELETE FROM ${table} WHERE`)).length, 1, table);
	}
	assert.equal(inspections, retired.length * 2);
	assert.equal(peakInspections, 16, 'only one bounded batch of file inspections should be in flight');
	assert.equal(bufferedRows, 0, 'retention planning must stream both inventories instead of buffering query results');
	assert.equal(bufferedOwnership, 0, 'SQLite should exclude retained body owners before transferring reclamation candidates');
});

test('current media selection reads all exact retained revisions with one prepared lookup', (context) => {
	using database = new DatabaseSync(':memory:');
	initializeSoundscaperDesktopProjectLibraryDatabase(database);
	const projects = Array.from({ length: 16 }, (_, index) => projectRow(
		`entry-0${index}`, `project-${index}`, index.toString(16).repeat(64),
	));
	const media = projects.map((_, index) => mediaRow(index.toString(16), 'a'));
	for (const [index, project] of projects.entries()) insertRevision(database, project, media[index]!);
	const prepare = context.mock.method(database, 'prepare');
	const excluded = projects[4]!;
	assert.deepEqual(selectSoundscaperDesktopProjectLibraryCurrentMedia(
		database, metadata(1, projects, media), excluded.projectId,
	), media.filter((_, index) => index !== 4));
	const ownershipQueries = prepare.mock.calls.filter(({ arguments: [sql] }) =>
		String(sql).includes('project_revisions') || String(sql).includes('project_revision_bodies'));
	assert.equal(ownershipQueries.length, 1);
	prepare.mock.restore();
	const nonexistent = { ...projects[0]!, projectRevision: 7, metadataFile: `entry-00/7-${projects[0]!.sha256}.json` };
	assert.throws(() => selectSoundscaperDesktopProjectLibraryCurrentMedia(
		database, metadata(2, [nonexistent], media),
	), /revision is absent/iu);
	database.prepare('DELETE FROM project_revision_bodies WHERE project_id = ?').run(projects[0]!.projectId);
	assert.deepEqual(selectSoundscaperDesktopProjectLibraryCurrentMedia(
		database, metadata(3, [projects[0]!], media),
	), []);
});

function projectRow(
	id: string,
	projectId: string,
	sha256: string,
): Readonly<SoundscaperDesktopLibraryProject> {
	return {
		id,
		projectId,
		name: projectId,
		metadataFile: `${id}/0-${sha256}.json`,
		preferredProduct: 'soundscaper',
		updatedAtMs: 0,
		schemaFamily: 'soundscaper',
		schemaVersion: 1,
		projectRevision: 0,
		byteLength: 2,
		sha256,
	};
}

function mediaRow(idDigit: string, digestDigit: string): Readonly<SoundscaperDesktopLibraryMedia> {
	const id = `f${idDigit.repeat(64)}`;
	return {
		id,
		relativeFile: freezeRelativeFileForSoundscaperDesktopLibraryBinding(id),
		category: 'audio-freeze',
		byteLength: 4,
		sha256: digestDigit.repeat(64),
	};
}

function metadata(
	revision: number,
	projects: readonly Readonly<SoundscaperDesktopLibraryProject>[],
	media: readonly Readonly<SoundscaperDesktopLibraryMedia>[],
) {
	return validateSoundscaperDesktopLibraryMetadata({ schemaVersion: 1, revision, projects, media });
}

function insertRevision(
	database: DatabaseSync,
	project: Readonly<SoundscaperDesktopLibraryProject>,
	media: Readonly<SoundscaperDesktopLibraryMedia>,
): void {
	database.prepare(`
		INSERT INTO project_revisions (
			project_id, project_revision, project_sha256, entry_id, relative_file,
			byte_length, document_json, published_at_ms
		) VALUES (?, ?, ?, ?, ?, ?, '{}', 0)
	`).run(
		project.projectId, project.projectRevision, project.sha256, project.id,
		project.metadataFile, project.byteLength,
	);
	database.prepare(`
		INSERT INTO managed_bodies (
			body_id, kind, encoding, binding_id, source_id, storage_key, relative_file,
			mime_type, byte_length, sha256, descriptor_json, state, published_at_ms
		) VALUES (?, 'audio-freeze', 'audio-f32le-chunks-v1', ?, ?, ?, ?,
			'application/vnd.soundscaper.audio-f32le-chunks', ?, ?, '{}', 'published', 0)
	`).run(media.id, media.id, `${project.projectId}-source`, `${project.projectId}-storage`,
		media.relativeFile, media.byteLength, media.sha256);
	database.prepare(`
		INSERT INTO project_revision_bodies
		(project_id, project_revision, ordinal, body_id) VALUES (?, ?, 0, ?)
	`).run(project.projectId, project.projectRevision, media.id);
}

function installMetadata(database: DatabaseSync, value: ReturnType<typeof metadata>): void {
	const json = JSON.stringify(value);
	database.prepare(`
		UPDATE library_metadata SET revision = ?, json = ?, digest = ?, published_at_ms = 0
		WHERE singleton = 1
	`).run(value.revision, json, createHash('sha256').update(json).digest('hex'));
}

function insertCompletedJournal(
	database: DatabaseSync,
	previous: ReturnType<typeof metadata>,
	next: ReturnType<typeof metadata>,
	project: Readonly<SoundscaperDesktopLibraryProject>,
	media: Readonly<SoundscaperDesktopLibraryMedia>,
): void {
	const previousJson = JSON.stringify(previous);
	const nextJson = JSON.stringify(next);
	database.prepare(`
		INSERT INTO publication_journal (
			transaction_id, state, expected_metadata_revision,
			previous_metadata_json, previous_metadata_digest,
			next_metadata_json, next_metadata_digest,
			project_id, project_revision, project_sha256, entry_id,
			project_relative_file, project_byte_length, project_json,
			bodies_json, stages_json, lease_id, fencing_token,
			created_at_ms, completed_at_ms
		) VALUES (?, 'complete', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, '[]', ?, 1, 0, 0)
	`).run(
		'c'.repeat(48), previous.revision,
		previousJson, createHash('sha256').update(previousJson).digest('hex'),
		nextJson, createHash('sha256').update(nextJson).digest('hex'),
		project.projectId, project.projectRevision, project.sha256, project.id,
		project.metadataFile, project.byteLength,
		JSON.stringify([{
			bodyId: media.id,
			mediaRelativeFile: media.relativeFile,
			descriptor: {
				kind: 'audio-freeze',
				encoding: 'audio-f32le-chunks-v1',
				bindingId: media.id,
				sourceId: `${project.projectId}-source`,
				storageKey: `${project.projectId}-storage`,
				mimeType: 'application/vnd.soundscaper.audio-f32le-chunks',
				byteLength: media.byteLength,
				sha256: media.sha256,
			},
		}]),
		'a'.repeat(48),
	);
}

async function writeManagedFile(root: string, relativeFile: string): Promise<void> {
	const path = join(root, ...relativeFile.split('/'));
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, new Uint8Array([1]));
}

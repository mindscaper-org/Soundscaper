/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { SoundscaperDesktopProjectLibraryCatalog } from '../desktop/soundscaper-project-library-catalog.ts';
import {
	createSoundscaperDesktopProjectLibraryHandshake,
	createSoundscaperDesktopProjectLibraryPaths,
} from '../desktop/soundscaper-project-library-contract.ts';
import { initializeSoundscaperDesktopProjectLibraryDatabase } from '../desktop/soundscaper-project-library-database.ts';
import { SoundscaperDesktopDocumentSizeAdmission } from '../desktop/soundscaper-project-library-document-size-warning.ts';
import { SoundscaperDesktopProjectLibraryLifecycleHost } from '../desktop/soundscaper-project-library-lifecycle-host.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { freezeRelativeFileForSoundscaperDesktopLibraryBinding } from '../desktop/soundscaper-project-library-media-binding.ts';
import type { SoundscaperDesktopLibraryMetadata } from '../desktop/soundscaper-project-library-metadata.ts';
import { SoundscaperDesktopProjectLibraryPublicationHost } from '../desktop/soundscaper-project-library-publication-host.ts';
import { readSoundscaperDesktopProjectLibraryMetadataSnapshot } from '../desktop/soundscaper-project-library-publication-persistence.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

test('twenty native project listings parse the same SQLite metadata row once', async (context) => {
	const { appDataPath, catalog, database, metadata, json } = await openCatalog(context);
	const host = SoundscaperDesktopProjectLibraryPublicationHost.create({ database, appDataPath });
	host.acceptHandshake(catalog.localHandshake);
	const lease = catalog.acquireLease({ ttlMs: 30_000 });
	const lifecycle = SoundscaperDesktopProjectLibraryLifecycleHost.create({ catalog, host, lease });
	const parse = JSON.parse;
	let parses = 0;
	context.mock.method(JSON, 'parse', (value: string, reviver?: Parameters<typeof parse>[1]): unknown => {
		if (value === json) parses += 1;
		return parse(value, reviver) as unknown;
	});

	for (let index = 0; index < 20; index += 1) {
		const snapshot = lifecycle.listProjects();
		assert.equal(snapshot.metadataRevision, 1);
		assert.equal(snapshot.projects.length, 32);
		assert.equal(snapshot.projects[0]?.title, metadata.projects.at(-1)?.name);
	}
	assert.equal(parses, 1);

	const snapshot = catalog.readMetadata();
	const [project] = snapshot.projects;
	const [media] = snapshot.media;
	assert.ok(project && media);
	assert.equal(Reflect.set(snapshot, 'revision', 10), false);
	assert.equal(Reflect.set(snapshot.projects, '0', null), false);
	assert.equal(Reflect.set(snapshot.media, '0', null), false);
	assert.equal(Reflect.set(project, 'name', 'Changed by caller'), false);
	assert.equal(Reflect.set(media, 'byteLength', 0), false);
	assert.equal(catalog.readMetadata(), snapshot);
	assert.deepEqual(snapshot, metadata);
});

test('native List ranks saved timestamps numerically before formatting project summaries', async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-catalog-date-order-'));
	context.after(() => rm(appDataPath, { recursive: true, force: true }));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-catalog-order' },
		onLeaseLost: () => undefined, testControl: null,
	});
	try {
		const catalog = catalogMetadata(4_096);
		const specialTimestamps = [Date.UTC(10_000, 0, 1), Date.UTC(2030, 0, 1), Date.UTC(2030, 0, 1)];
		const projects = catalog.projects.map((project, index) => ({
			...project, updatedAtMs: specialTimestamps[index] ?? Date.UTC(2026, 0, 1) + (index * 1_093 % 2_048) * 1_000,
		}));
		const byId = new Map(projects.map(project => [project.projectId, project]));
		const json = JSON.stringify({ ...catalog, projects });
		using database = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(appDataPath).databasePath);
		const writeCatalog = database.prepare(`UPDATE library_metadata SET revision = 1, json = ?, digest = ?, published_at_ms = 1
			WHERE singleton = 1`);
		writeCatalog.run(json, sha256(json));
		const session = main.openSession(handshake);
		const compare = String.prototype.localeCompare;
		let dateComparisons = 0;
		const observed = context.mock.method(String.prototype, 'localeCompare', function (
			this: string, ...args: Parameters<typeof compare>
		) {
			if (this.endsWith('Z') && args[0].endsWith('Z')) dateComparisons += 1;
			return compare.call(this, ...args);
		});
		const formatted = context.mock.method(Date.prototype, 'toISOString');
		const parsed = context.mock.method(Date, 'parse');
		const list = await session.listProjects().finally(() => {
			observed.mock.restore(); formatted.mock.restore(); parsed.mock.restore();
		});
		context.diagnostic(`First native List formatted ${String(formatted.mock.callCount())} dates and parsed ${String(parsed.mock.callCount())}`);
		assert.equal(formatted.mock.callCount(), projects.length);
		assert.equal(parsed.mock.callCount(), 0);
		assert.equal(list.metadataRevision, 1);
		assert.equal(list.projects.length, projects.length);
		assert.deepEqual(list.projects.slice(0, 3).map(({ id }) => id), projects.slice(0, 3).map(({ projectId }) => projectId));
		assert.equal(dateComparisons, 0, 'numeric ordering needs no collation of formatted dates');
		let previous = Number.POSITIVE_INFINITY;
		for (const { id, title, revision, updatedAt } of list.projects) {
			const saved = byId.get(id);
			assert.ok(saved);
			assert.equal(title, saved.name);
			assert.equal(revision, saved.projectRevision);
			assert.equal(Date.parse(updatedAt), saved.updatedAtMs);
			assert.ok(saved.updatedAtMs <= previous);
			previous = saved.updatedAtMs;
		}
		assert.equal(await session.listProjects(), list);
		writeCatalog.run(json, '0'.repeat(64));
		await assert.rejects(session.listProjects(), /digest and revision integrity/u);

		const invalidDate = JSON.stringify({ ...catalog, projects: [{ ...projects[0], updatedAtMs: Number.MAX_SAFE_INTEGER }] });
		writeCatalog.run(invalidDate, sha256(invalidDate));
		await assert.rejects(session.listProjects(), /Invalid time value/u);
	} finally { await main.close(); }
});

test('a warm native catalog observes changes to every field of the SQLite row', async (context) => {
	const { catalog, writer, metadata, json, digest } = await openCatalog(context);
	const initial = catalog.readMetadata();
	const writeRow = writer.prepare(`
		UPDATE library_metadata SET revision = ?, json = ?, digest = ?, published_at_ms = ?
		WHERE singleton = 1
	`);

	writeRow.run(1, json, digest, 2);
	const differentTimestamp = catalog.readMetadata();
	assert.notEqual(differentTimestamp, initial);
	assert.deepEqual(differentTimestamp, initial);
	assert.equal(catalog.readMetadata(), differentTimestamp);

	writeRow.run(1, json, '0'.repeat(64), 2);
	assert.throws(() => catalog.readMetadata(), /digest and revision integrity/u);
	writeRow.run(2, json, digest, 2);
	assert.throws(() => catalog.readMetadata(), /digest and revision integrity/u);

	const renamed = JSON.stringify({
		...metadata,
		projects: metadata.projects.map((project, index) => index === 0
			? { ...project, name: 'Renamed in SQLite' }
			: project),
	});
	writeRow.run(1, renamed, digest, 2);
	assert.throws(() => catalog.readMetadata(), /digest and revision integrity/u);
	writeRow.run(1, renamed, sha256(renamed), 2);
	const replacement = catalog.readMetadata();
	assert.equal(replacement.revision, initial.revision);
	assert.equal(replacement.projects[0]?.name, 'Renamed in SQLite');
	assert.equal(catalog.readMetadata(), replacement);

	writer.exec('DELETE FROM library_metadata WHERE singleton = 1');
	assert.throws(() => catalog.readMetadata(), /metadata row is missing/u);
});

test('native catalog reads reuse the prepared metadata query and execute it for every request', async (context) => {
	const { catalog, database, writer } = await openCatalog(context);
	const prepare = database.prepare.bind(database);
	let preparations = 0;
	context.mock.method(database, 'prepare', (query: string) => {
		if (query.includes('FROM library_metadata WHERE singleton = 1')) preparations += 1;
		return prepare(query);
	});

	for (let index = 0; index < 20; index += 1) assert.equal(catalog.readMetadata().revision, 1);
	assert.equal(preparations, 1);
	writer.exec('DELETE FROM library_metadata WHERE singleton = 1');
	assert.throws(() => catalog.readMetadata(), /metadata row is missing/u);
	assert.equal(preparations, 1);
});

test('publication and catalog reads share exact metadata work on one SQLite connection', async (context) => {
	const { catalog, database, writer, metadata, json } = await openCatalog(context);
	const prepare = database.prepare.bind(database);
	const parse = JSON.parse;
	let preparations = 0;
	let reads = 0;
	let parses = 0;
	context.mock.method(database, 'prepare', (query: string) => {
		const statement = prepare(query);
		if (query.includes('FROM library_metadata WHERE singleton = 1')) {
			preparations += 1;
			const get = statement.get.bind(statement);
			context.mock.method(statement, 'get', () => { reads += 1; return get(); });
		}
		return statement;
	});
	context.mock.method(JSON, 'parse', (value: string, reviver?: Parameters<typeof parse>[1]): unknown => {
		if (value === json) parses += 1;
		return parse(value, reviver) as unknown;
	});
	const listed = catalog.readMetadata();
	const published = Array.from({ length: 20 }, () => readSoundscaperDesktopProjectLibraryMetadataSnapshot(database));
	assert.deepEqual({ preparations, reads, parses }, { preparations: 1, reads: 21, parses: 1 });
	assert.ok(published.every(({ metadata }) => metadata === listed));

	const writeRow = writer.prepare('UPDATE library_metadata SET json = ?, digest = ? WHERE singleton = 1');
	const renamed = JSON.stringify({ ...metadata, projects: metadata.projects.map((project, index) =>
		index === 0 ? { ...project, name: 'Updated by a second connection' } : project) });
	writeRow.run(renamed, sha256(json));
	assert.throws(() => readSoundscaperDesktopProjectLibraryMetadataSnapshot(database), /digest and revision integrity/u);
	writeRow.run(renamed, sha256(renamed));
	const replacement = readSoundscaperDesktopProjectLibraryMetadataSnapshot(database);
	assert.equal(replacement.metadata.revision, listed.revision);
	assert.equal(replacement.metadata.projects[0]?.name, 'Updated by a second connection');
	assert.equal(catalog.readMetadata(), replacement.metadata);
	assert.deepEqual({ preparations, reads }, { preparations: 1, reads: 24 });
});

test('main sessions reuse unchanged project summaries and refresh from externally replaced metadata', async (context) => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-catalog-projection-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath,
		handshake,
		owner: { product: 'soundscaper', processId: process.pid, instanceId: 'catalog-projection-test' },
		onLeaseLost: () => undefined,
		testControl: null,
	}).catch(async (error: unknown) => {
		await rm(appDataPath, { recursive: true, force: true });
		throw error;
	});
	const { databasePath } = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
	const database = new DatabaseSync(databasePath);
	context.after(async () => {
		try { database.close(); await main.close(); }
		finally { await rm(appDataPath, { recursive: true, force: true }); }
	});
	const session = main.openSession(handshake);
	const metadata = catalogMetadata();
	const writeRow = database.prepare(`
		UPDATE library_metadata SET revision = 1, json = ?, digest = ?, published_at_ms = 1
		WHERE singleton = 1
	`);
	const json = JSON.stringify(metadata);
	writeRow.run(json, sha256(json));
	const format = Date.prototype.toISOString;
	let formattedDates = 0;
	context.mock.method(Date.prototype, 'toISOString', function formatCatalogDate(this: Date): string {
		const time = this.getTime();
		if (time >= 0 && time < metadata.projects.length) formattedDates += 1;
		return format.call(this);
	});

	const first = await session.listProjects();
	assert.equal(first.projects.length, 32);
	const formattedFirstList = formattedDates;
	assert.ok(formattedFirstList >= first.projects.length);
	for (let index = 1; index < 20; index += 1) assert.deepEqual(await session.listProjects(), first);
	assert.equal(formattedDates, formattedFirstList);

	const [firstProject] = first.projects;
	const [transportedProject] = structuredClone(first).projects;
	assert.ok(firstProject && transportedProject);
	assert.equal(Reflect.set(firstProject, 'title', 'Mutation'), false);
	assert.equal(Reflect.set(transportedProject, 'title', 'Mutation'), true);
	assert.equal((await session.listProjects()).projects[0]?.title, metadata.projects.at(-1)?.name);

	const renamed = JSON.stringify({
		...metadata,
		projects: metadata.projects.map((project, index) => index === 0
			? { ...project, name: 'Most recently updated project', updatedAtMs: 100 }
			: project),
	});
	writeRow.run(renamed, sha256(json));
	await assert.rejects(() => session.listProjects(), /digest and revision integrity/u);
	writeRow.run(renamed, sha256(renamed));
	const replacement = await session.listProjects();
	assert.equal(replacement.metadataRevision, first.metadataRevision);
	assert.equal(replacement.projects[0]?.title, 'Most recently updated project');
	assert.equal(first.projects[0]?.title, metadata.projects.at(-1)?.name);
});

test('native Save and the first subsequent List share one validation of the exact committed catalog', async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-catalog-reclamation-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	let committedJson: unknown;
	const committedCatalog: { readJson?: () => unknown } = {};
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'catalog-reclamation-test' },
		onLeaseLost: () => undefined,
		testControl: { leaseTtlMs: 30_000, renewIntervalMs: 10_000, checkpoint(point: string) {
			if (point === 'complete') committedJson = committedCatalog.readJson?.();
		} },
	}).catch(async (error: unknown) => {
		await rm(appDataPath, { recursive: true, force: true });
		throw error;
	});
	context.after(async () => {
		try { await main.close(); }
		finally { await rm(appDataPath, { recursive: true, force: true }); }
	});
	const { databasePath } = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
	using database = new DatabaseSync(databasePath);
	const catalog = { ...catalogMetadata(4_096), media: [] };
	const write = database.prepare('UPDATE library_metadata SET revision = ?, json = ?, digest = ? WHERE singleton = 1');
	const initialJson = JSON.stringify(catalog);
	write.run(catalog.revision, initialJson, sha256(initialJson));
	const insert = database.prepare(`INSERT INTO project_revisions
		(project_id, project_revision, project_sha256, entry_id, relative_file, byte_length, document_json, published_at_ms)
		VALUES (?, ?, ?, ?, ?, ?, '{}', ?)`);
	database.exec('BEGIN IMMEDIATE');
	for (const row of catalog.projects) {
		insert.run(row.projectId, row.projectRevision, row.sha256, row.id, row.metadataFile, row.byteLength, row.updatedAtMs);
	}
	database.exec('COMMIT');
	const select = database.prepare('SELECT json FROM library_metadata WHERE singleton = 1');
	committedCatalog.readJson = () => select.get()?.json;
	const session = main.openSession(handshake);
	assert.equal((await session.listProjects()).projects.length, catalog.projects.length);
	const project = createSoundscaperProject({ id: 'real-reclaim-catalog-project', title: 'Reclamation copy control' });
	const publicationId = 'c'.repeat(48);
	const parse = JSON.parse;
	let exactParses = 0;
	const observer = context.mock.method(JSON, 'parse', (value: string, reviver?: Parameters<typeof parse>[1]): unknown => {
		if (value === committedJson) exactParses++;
		return parse(value, reviver);
	});
	const encode = TextEncoder.prototype.encode;
	let predecessorEncodes = 0;
	const measureEncoding = context.mock.method(TextEncoder.prototype, 'encode', function (
		this: TextEncoder, ...args: Parameters<typeof encode>
	) {
		if (args[0] === initialJson) predecessorEncodes++;
		return encode.call(this, ...args);
	});
	const stringify = JSON.stringify;
	let predecessorSerializations = 0;
	const measureSerialization = context.mock.method(JSON, 'stringify', (...args: unknown[]) => {
		const serialized = Reflect.apply(stringify, JSON, args) as string | undefined;
		if (serialized === initialJson) predecessorSerializations++;
		return serialized;
	});
	const admit = SoundscaperDesktopDocumentSizeAdmission.prototype.admit;
	let predecessorVisits = 0;
	const measureAdmission = context.mock.method(SoundscaperDesktopDocumentSizeAdmission.prototype, 'admit', function (
		this: SoundscaperDesktopDocumentSizeAdmission, ...[document, previous, assertCurrent]: Parameters<typeof admit>
	) {
		return admit.call(this, document, new Proxy(previous, {
			get(target, key, receiver): unknown {
				if (typeof key === 'string' && /^\d+$/u.test(key)) predecessorVisits++;
				return Reflect.get(target, key, receiver);
			},
		}), assertCurrent);
	});
	const filter = Array.prototype.filter;
	let plannedVisits = 0;
	Object.defineProperty(Array.prototype, 'filter', { value(this: unknown[], ...args: unknown[]): unknown[] {
		if (this.length >= catalog.projects.length && new Error().stack?.includes('planSoundscaperDesktopProjectLibraryPublication')) plannedVisits += this.length;
		return Reflect.apply(filter, this, args) as unknown[];
	} });
	try {
		await session.beginPublication({ publicationId, expectedMetadataRevision: catalog.revision, expectedProject: null, project, bodies: [] });
		const result = await session.finishPublication({ publicationId });
		const json = committedJson;
		assert.ok(typeof json === 'string');
		assert.equal(exactParses, 1, 'reclamation validates the committed SQLite row');
		const list = await session.listProjects();
		assert.equal(list.metadataRevision, result.metadataRevision);
		assert.equal(list.projects.length, catalog.projects.length + 1);
		assert.deepEqual(await session.readProjectBundle(project.id), result);
		assert.equal(exactParses, 1, 'the first List and Open reuse that exact detached row');

		const changedJson = json.replace('atmosphere and field recording session', 'atmosphere and voice recording session');
		assert.notEqual(changedJson, json);
		assert.equal(Buffer.byteLength(changedJson), Buffer.byteLength(json));
		write.run(result.metadataRevision, changedJson, sha256(json));
		try { await assert.rejects(session.listProjects(), /digest and revision integrity/u); }
		finally { write.run(result.metadataRevision, json, sha256(json)); }
		assert.deepEqual(await session.readProjectBundle(project.id), result);

		const renamed = applySoundscaperProjectCommand(project, { type: 'project/rename', title: 'Reclamation copy renamed' });
		const renamePublication = 'e'.repeat(48);
		await session.beginPublication({ publicationId: renamePublication, expectedMetadataRevision: result.metadataRevision,
			expectedProject: { projectRevision: result.project.projectRevision, projectSha256: result.project.sha256 },
			project: renamed, bodies: [] });
		const edited = await session.finishPublication({ publicationId: renamePublication });
		assert.equal(edited.document, JSON.stringify(renamed));
		assert.deepEqual(await session.readProjectBundle(project.id), edited);
		assert.equal(plannedVisits, 2 * catalog.projects.length + 1, 'Create and Rename each traverse the prior projects only to build the successor');
		assert.equal(measureAdmission.mock.callCount(), 2);
		assert.equal(predecessorVisits, 0, 'Save sizes below the native warning threshold never scan prior document sizes');
		assert.equal(predecessorEncodes, 2,
			`Save reuses its admitted ${String(Buffer.byteLength(initialJson))}-byte catalog when retention keeps the whole media inventory`);
		assert.equal(predecessorSerializations, 3, 'Save does not reserialize the complete catalog to admit unchanged retained media');

		const currentJson = committedJson;
		assert.ok(typeof currentJson === 'string');
		const otherCatalog = currentJson.replace('atmosphere and field recording session', 'atmosphere and voice recording session');
		assert.notEqual(otherCatalog, currentJson);
		assert.equal(Buffer.byteLength(otherCatalog), Buffer.byteLength(currentJson));
		const latest = applySoundscaperProjectCommand(renamed, { type: 'project/rename', title: 'Reclamation copy final edit' });
		const next = { expectedMetadataRevision: edited.metadataRevision, project: latest, bodies: [],
			expectedProject: { projectRevision: edited.project.projectRevision, projectSha256: edited.project.sha256 } };
		const conflicting = 'a'.repeat(48);
		await session.beginPublication({ ...next, publicationId: conflicting });
		write.run(edited.metadataRevision, otherCatalog, sha256(otherCatalog));
		try { await assert.rejects(session.finishPublication({ publicationId: conflicting }), /changed before journal preparation/u); }
		finally { write.run(edited.metadataRevision, currentJson, sha256(currentJson)); }
		assert.deepEqual(await session.readProjectBundle(project.id), edited);

		const reordered = Object.entries(JSON.parse(currentJson) as Record<string, unknown>).reverse();
		const equivalent = JSON.stringify(Object.fromEntries(reordered));
		assert.notEqual(equivalent, currentJson);
		const retrying = 'b'.repeat(48);
		await session.beginPublication({ ...next, publicationId: retrying });
		write.run(edited.metadataRevision, equivalent, sha256(equivalent));
		const committed = await session.finishPublication({ publicationId: retrying });
		assert.equal(committed.document, JSON.stringify(latest));
		assert.deepEqual(await session.readProjectBundle(project.id), committed);
	} finally {
		Object.defineProperty(Array.prototype, 'filter', { value: filter });
		measureSerialization.mock.restore();
		measureEncoding.mock.restore();
		measureAdmission.mock.restore();
		observer.mock.restore();
	}
});

test('native Recovery looks up the current revision without visiting unrelated catalog projects', async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-catalog-recovery-index-'));
	context.after(() => rm(appDataPath, { recursive: true, force: true }));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-recovery-catalog' },
		onLeaseLost: () => undefined, testControl: null,
	});
	try {
		const session = main.openSession(handshake);
		const project = createSoundscaperProject({ id: 'real-recovery-index-project', title: 'The current recovered project' });
		const publicationId = 'c'.repeat(48);
		await session.beginPublication({ publicationId, expectedMetadataRevision: 0, expectedProject: null, project, bodies: [] });
		const committed = await session.finishPublication({ publicationId });
		using database = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(appDataPath).databasePath);
		const { metadata } = readSoundscaperDesktopProjectLibraryMetadataSnapshot(database);
		const otherProjects = catalogMetadata(4_095).projects;
		const projects = [...otherProjects, committed.project];
		const json = JSON.stringify({ ...metadata, projects });
		const writeCatalog = database.prepare('UPDATE library_metadata SET json = ?, digest = ? WHERE singleton = 1');
		writeCatalog.run(json, sha256(json));
		const selection = { projectId: project.id, revision: committed.project.projectRevision };
		const [expected] = main.readProjectRecoveryCandidates(project.id);
		assert.ok(expected);
		assert.equal(expected.kind, 'current');
		assert.equal(expected.diagnostic, undefined);
		assert.deepEqual(expected.project, project);
		type ProjectPredicate = (row: unknown, index: number, rows: readonly unknown[]) => unknown;
		const find: (this: readonly unknown[], predicate: ProjectPredicate, receiver?: unknown) => unknown = Array.prototype.find;
		const original = Object.getOwnPropertyDescriptor(Array.prototype, 'find');
		assert.ok(original);
		let catalogVisits = 0;
		Object.defineProperty(Array.prototype, 'find', {
			...original,
			value(this: readonly unknown[], predicate: ProjectPredicate, receiver?: unknown): unknown {
				if (this.length !== projects.length) return find.call(this, predicate, receiver);
				return find.call(this, (row, index, rows) => {
					catalogVisits++;
					return predicate.call(receiver, row, index, rows);
				});
			},
		});
		try {
			for (let index = 0; index < 4; index += 1) {
				assert.deepEqual(main.readProjectRecoveryCandidates(project.id), [expected]);
				assert.deepEqual(main.readProjectRecoveryCandidate(selection), expected);
			}
		} finally { Object.defineProperty(Array.prototype, 'find', original); }
		assert.equal(catalogVisits, 0);

		const sha = 'f'.repeat(64);
		const changedProject = { ...committed.project, sha256: sha,
			metadataFile: committed.project.metadataFile.replace(committed.project.sha256, sha) };
		const changed = JSON.stringify({ ...metadata, projects: [...otherProjects, changedProject] });
		writeCatalog.run(changed, sha256(changed));
		assert.match(main.readProjectRecoveryCandidate(selection)?.diagnostic ?? '', /differs from the current catalog checksum/u);
		writeCatalog.run(json, '0'.repeat(64));
		assert.deepEqual(main.readProjectRecoveryCandidate(selection), { ...expected, kind: 'revision' });
		writeCatalog.run(json, sha256(json));
		assert.deepEqual(main.readProjectRecoveryCandidate(selection), expected);
		assert.equal(main.readProjectRecoveryCandidate({ ...selection, revision: selection.revision + 1 }), null);
	} finally { await main.close(); }
});

async function openCatalog(context: test.TestContext) {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-catalog-cache-'));
	const connections: DatabaseSync[] = [];
	context.after(async () => {
		for (const connection of connections) connection.close();
		await rm(appDataPath, { recursive: true, force: true });
	});
	const databasePath = join(appDataPath, 'catalog.sqlite');
	const database = new DatabaseSync(databasePath);
	connections.push(database);
	initializeSoundscaperDesktopProjectLibraryDatabase(database);
	const metadata = catalogMetadata();
	const json = JSON.stringify(metadata);
	const digest = sha256(json);
	database.prepare(`
		UPDATE library_metadata SET revision = 1, json = ?, digest = ?, published_at_ms = 1
		WHERE singleton = 1
	`).run(json, digest);
	const writer = new DatabaseSync(databasePath);
	connections.push(writer);
	const catalog = SoundscaperDesktopProjectLibraryCatalog.create({
		database,
		owner: { product: 'soundscaper', processId: process.pid, instanceId: 'catalog-cache-test' },
	});
	catalog.acceptHandshake(createSoundscaperDesktopProjectLibraryHandshake());
	return { appDataPath, catalog, database, writer, metadata, json, digest };
}

function catalogMetadata(projectCount = 32): SoundscaperDesktopLibraryMetadata {
	const id = `f${'1'.repeat(64)}`;
	const sha = '2'.repeat(64);
	return {
		schemaVersion: 1,
		revision: 1,
		projects: Array.from({ length: projectCount }, (_, index) => {
			const entryId = `project-library-catalog-entry-${index}`;
			return {
				id: entryId,
				projectId: `soundscaper-catalog-project-${index}`,
				name: `Soundscaper catalog project ${index}: atmosphere and field recording session`,
				metadataFile: `${entryId}/0-${sha}.json`,
				preferredProduct: 'soundscaper',
				updatedAtMs: index,
				schemaFamily: 'soundscaper',
				schemaVersion: 1,
				projectRevision: 0,
				byteLength: 2,
				sha256: sha,
			};
		}),
		media: [{
			id,
			relativeFile: freezeRelativeFileForSoundscaperDesktopLibraryBinding(id),
			category: 'audio-freeze',
			byteLength: 4,
			sha256: sha,
		}],
	};
}

function sha256(json: string): string {
	return createHash('sha256').update(json).digest('hex');
}

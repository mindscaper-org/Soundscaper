/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import { link, mkdir, mkdtemp, open, readFile, rename, rm, unlink, writeFile, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import {
	createSoundscaperDesktopProjectLibraryHandshake,
	createSoundscaperDesktopProjectLibraryPaths,
	DESKTOP_PROJECT_LIBRARY_APPLICATION_ID,
	DESKTOP_PROJECT_LIBRARY_DATABASE_VERSION,
} from '../desktop/soundscaper-project-library-contract.ts';
import {
	assertSoundscaperDesktopProjectLibraryDatabaseIdentity,
	initializeSoundscaperDesktopProjectLibraryDatabase,
} from '../desktop/soundscaper-project-library-database.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { SoundscaperDesktopProjectLibraryManagedBodies } from '../desktop/soundscaper-project-library-managed-bodies.ts';
import { createLegacySoundscaperDesktopLibraryFreezeMediaBinding, freezeRelativeFileForSoundscaperDesktopLibraryBinding } from '../desktop/soundscaper-project-library-media-binding.ts';
import { encodeSoundscaperDesktopProjectLibraryMetadataRow } from '../desktop/soundscaper-project-library-persistence-codecs.ts';
import { readSoundscaperDesktopProjectLibraryMetadataSnapshot } from '../desktop/soundscaper-project-library-publication-persistence.ts';
import { createSoundscaperDesktopProjectLibraryTransferBodies } from '../desktop/soundscaper-project-library-transfer-contract.ts';
import { SoundscaperDesktopProjectLibraryTransferService } from '../desktop/soundscaper-project-library-transfer-service.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { deferred } from './helpers/async-test-control.ts';

void test('native Duplicate reuses the authenticated file for an exact Freeze binding', async context => {
	const fixture = await publishedFixture(context);
	const sourcePath = fixture.bodyPath(fixture.bindingId);
	const probe = join(fixture.paths.libraryRoot, 'duplicate-freeze-link-probe');
	let supportsLink = true;
	try { await link(sourcePath, probe); }
	catch (error) {
		assert.ok(error instanceof Error && 'code' in error && ['EXDEV', 'EPERM', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EMLINK'].includes(String(error.code)));
		supportsLink = false;
	}
	if (supportsLink) await unlink(probe);
	const { duplicate, staged } = await fixture.duplicate();
	assert.equal(duplicate.bodies[0]?.bindingId, fixture.bindingId);
	assert.deepEqual(staged, supportsLink ? fileIdentity(sourcePath) : null);
	assert.deepEqual(await readFile(sourcePath), fixture.bytes);
});

void test('native Duplicate streams a legacy Freeze binding into the canonical destination', async context => {
	const fixture = await publishedFixture(context);
	const legacyId = await installLegacyBinding(fixture);
	assert.equal((await fixture.session.readProjectBundle(fixture.source.project.projectId))?.bodies[0]?.bindingId, legacyId);
	const legacyFile = fixture.bodyPath(legacyId);
	const { duplicate, staged } = await fixture.duplicate();
	assert.equal(duplicate.bodies[0]?.bindingId, fixture.bindingId);
	assert.ok(staged);
	assert.equal(staged.size, fixture.bytes.byteLength);
	assert.notDeepEqual(staged, fileIdentity(legacyFile));
	assert.deepEqual(await readFile(fixture.bodyPath(fixture.bindingId)), fixture.bytes);
	assert.deepEqual(await readFile(legacyFile), fixture.bytes);
});

void test('native Duplicate refuses a mismatched persisted Freeze body path before preparing a copy', async context => {
	const fixture = await publishedFixture(context);
	using database = new DatabaseSync(fixture.paths.databasePath);
	database.prepare('UPDATE managed_bodies SET relative_file = ? WHERE body_id = ?').run('unexpected.scaf', fixture.bindingId);
	await assert.rejects(fixture.duplicate(), /managed body identity changed/u);
	assert.equal(await fixture.session.readProjectBundle('duplicate-freeze-copy'), null);
	assert.equal(database.prepare("SELECT COUNT(*) AS count FROM publication_journal WHERE state = 'prepared'").get()?.count, 0);
});

void test('native Duplicate matches many Freeze bodies without rescanning or revalidating their shape', async context => {
	const bodyCount = 48;
	const fixture = await publishedFixture(context, bodyCount);
	assert.equal(fixture.source.bodies.length, bodyCount);
	const readDescriptors = context.mock.method(SoundscaperDesktopProjectLibraryManagedBodies.prototype, 'readRevisionDescriptors');
	const inspectRecord = context.mock.method(Reflect, 'ownKeys');
	const filterDescriptor = Object.getOwnPropertyDescriptor(Array.prototype, 'filter');
	assert.ok(filterDescriptor);
	const filter = Array.prototype.filter;
	let comparisons = 0;
	Object.defineProperty(Array.prototype, 'filter', {
		...filterDescriptor,
		value<T>(this: T[], predicate: (value: T, index: number, array: T[]) => unknown, thisArg?: unknown) {
			if ((this[0] as { kind?: string } | undefined)?.kind === 'audio-freeze' &&
				new Error().stack?.includes('matchSourceBodies')) {
				return filter.call(this, (value, index, array) => {
					comparisons += 1;
					return predicate.call(thisArg, value as T, index, array as T[]);
				});
			}
			return filter.call(this, predicate, thisArg);
		},
	});
	try {
		const { duplicate } = await fixture.duplicate();
		assert.deepEqual(duplicate.bodies, fixture.source.bodies);
	} finally {
		readDescriptors.mock.restore();
		inspectRecord.mock.restore();
		Object.defineProperty(Array.prototype, 'filter', filterDescriptor);
	}
	assert.equal(comparisons, 0);
	const sourceDescriptors = readDescriptors.mock.calls.find(({ arguments: [id] }) => id === fixture.source.project.projectId)?.result;
	assert.equal(sourceDescriptors?.length, bodyCount);
	const repeatedChecks = inspectRecord.mock.calls.filter(({ arguments: [value] }) => sourceDescriptors?.some(body => body === value));
	assert.equal(repeatedChecks.length, 0);
});

for (const bodyCount of [48, 80]) {
	void test(`native Open and PCM ranges reuse exact persisted Freeze descriptors with ${String(bodyCount)} bodies`, async context => {
		const { session, source, paths, bytes } = await publishedFixture(context, bodyCount);
		using database = new DatabaseSync(paths.databasePath);
		const descriptors = new Set(database.prepare('SELECT descriptor_json AS document FROM managed_bodies')
			.all().map(({ document }) => document));
		assert.equal(descriptors.size, bodyCount);
		const parse = JSON.parse;
		let parses = 0;
		context.mock.method(JSON, 'parse', (document: string, reviver?: Parameters<typeof parse>[1]): unknown => {
			if (descriptors.has(document)) parses += 1;
			return parse(document, reviver) as unknown;
		});
		for (let index = 0; index < 6; index += 1) {
			assert.deepEqual(await session.readProjectBundle(source.project.projectId), source);
		}
		const body = source.bodies.at(-1);
		assert.ok(body);
		const range = await session.readBodyChunk({
			projectId: source.project.projectId, metadataRevision: source.metadataRevision, projectRevision: source.project.projectRevision,
			projectSha256: source.project.sha256, body, offset: 0, length: 4,
		});
		assert.deepEqual(Buffer.from(range), bytes.subarray(0, 4));
		assert.equal(parses, bodyCount + 5 * Math.max(0, bodyCount - 64));
	});
}

void test('native Open reuses both live revision queries for plain and frozen projects', async context => {
	const { session, source, paths } = await publishedFixture(context, 2);
	const project = createSoundscaperProject({ id: 'plain-open-project', title: 'Plain session' });
	const publicationId = 'c'.repeat(48);
	await session.beginPublication({
		publicationId, expectedMetadataRevision: source.metadataRevision, expectedProject: null, project, bodies: [],
	});
	const plain = await session.finishPublication({ publicationId });
	const frozen = { ...source, metadataRevision: plain.metadataRevision };
	const prepare = context.mock.method(DatabaseSync.prototype, 'prepare');
	try {
		for (let open = 0; open < 6; open++) {
			assert.deepEqual(await session.readProjectBundle(plain.project.projectId), plain);
			assert.deepEqual(await session.readProjectBundle(frozen.project.projectId), frozen);
		}
	} finally { prepare.mock.restore(); }
	using database = new DatabaseSync(paths.databasePath);
	const update = database.prepare('UPDATE project_revisions SET project_sha256 = ? WHERE project_id = ?');
	update.run('0'.repeat(64), plain.project.projectId);
	await assert.rejects(session.readProjectBundle(plain.project.projectId), /current project revision is missing or inconsistent/u);
	assert.deepEqual(await session.readProjectBundle(frozen.project.projectId), frozen);
	update.run(plain.project.sha256, plain.project.projectId);
	assert.deepEqual(await session.readProjectBundle(plain.project.projectId), plain);
	const statements = prepare.mock.calls.map(({ arguments: [sql] }) => String(sql));
	assert.deepEqual({
		revisions: statements.filter(sql => sql.includes('document_json AS document')).length,
		bodies: statements.filter(sql => sql.includes('FROM project_revision_bodies AS ownership')).length,
	}, { revisions: 1, bodies: 1 });
});

void test('native Open reuses the authenticated catalog while checking live SQLite changes', async context => {
	const { session, paths, source } = await publishedFixture(context, 4);
	const projectId = source.project.projectId;
	using database = new DatabaseSync(paths.databasePath);
	const { row, metadata } = readSoundscaperDesktopProjectLibraryMetadataSnapshot(database);
	assert.deepEqual(await session.readProjectBundle(projectId), source);
	const encode = context.mock.method(TextEncoder.prototype, 'encode');
	for (let index = 0; index < 6; index += 1) {
		assert.deepEqual(await session.readProjectBundle(projectId), source);
	}
	assert.equal(encode.mock.calls.filter(({ arguments: [text] }) => text === row.json).length, 0);
	encode.mock.restore();

	const write = database.prepare('UPDATE library_metadata SET revision = ?, json = ?, digest = ? WHERE singleton = 1');
	write.run(row.revision + 1, row.json, row.digest);
	await assert.rejects(session.readProjectBundle(projectId), /digest and revision integrity/u);
	write.run(row.revision, row.json, hash('changed digest'));
	await assert.rejects(session.readProjectBundle(projectId), /digest and revision integrity/u);
	const next = { ...metadata, revision: row.revision + 1 };
	const install = (value: typeof metadata) => {
		const replacement = encodeSoundscaperDesktopProjectLibraryMetadataRow(value, row.publishedAtMs);
		write.run(replacement.revision, replacement.json, replacement.digest);
	};
	install({ ...next, projects: [] });
	assert.equal(await session.readProjectBundle(projectId), null);
	install({ ...next, projects: [{ ...source.project, name: 'Changed catalog name' }] });
	await assert.rejects(session.readProjectBundle(projectId), /project document disagrees with its metadata/u);
	install({ ...next, media: next.media.slice(1) });
	await assert.rejects(session.readProjectBundle(projectId), /freeze body is absent from exact metadata inventory/u);
	install(next);
	assert.deepEqual(await session.readProjectBundle(projectId), { ...source, metadataRevision: next.revision });
});

void test('raw transfer hosts cannot forge authenticated metadata by freezing a catalog', async context => {
	const { paths, source } = await publishedFixture(context, 2);
	using database = new DatabaseSync(paths.databasePath);
	const { metadata, row } = readSoundscaperDesktopProjectLibraryMetadataSnapshot(database);
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const createSession = (catalog: typeof metadata) => SoundscaperDesktopProjectLibraryTransferService.create({
		host: {
			readProjectBundle: () => Promise.resolve({ metadata: catalog, document: source.document, bodies: source.bodies }),
			readBodyChunk: () => Promise.reject(new Error('Unexpected raw body read')),
		},
	}).openSession(handshake);
	const raw = Object.freeze({ ...metadata });
	const encode = context.mock.method(TextEncoder.prototype, 'encode');
	assert.deepEqual(await createSession(raw).readProjectBundle(source.project.projectId), source);
	assert.equal(encode.mock.calls.filter(({ arguments: [text] }) => text === row.json).length, 1);
	const forged = Object.freeze({ ...raw, projects: Object.freeze([source.project, source.project]) });
	await assert.rejects(createSession(forged).readProjectBundle(source.project.projectId), /duplicate project id/u);
});

void test('native Open and PCM ranges reject same-length changes to cached Freeze descriptor rows', async context => {
	const { session, source, paths, bytes } = await publishedFixture(context, 2);
	const [body, other] = source.bodies;
	assert.ok(body && other);
	const request = {
		projectId: source.project.projectId, metadataRevision: source.metadataRevision, projectRevision: source.project.projectRevision,
		projectSha256: source.project.sha256, body, offset: 0, length: 4,
	};
	assert.deepEqual(await session.readProjectBundle(request.projectId), source);
	assert.deepEqual(Buffer.from(await session.readBodyChunk(request)), bytes.subarray(0, 4));
	using database = new DatabaseSync(paths.databasePath);
	const original = database.prepare('SELECT descriptor_json FROM managed_bodies WHERE body_id = ?').get(body.bindingId)?.descriptor_json;
	assert.ok(typeof original === 'string');
	const update = database.prepare('UPDATE managed_bodies SET descriptor_json = ? WHERE body_id = ?');
	for (const replacement of [{ sourceId: other.sourceId }, { bindingId: other.bindingId }]) {
		const changed = JSON.stringify({ ...body, ...replacement });
		assert.notEqual(changed, original);
		assert.equal(Buffer.byteLength(changed), Buffer.byteLength(original));
		assert.equal(update.run(changed, body.bindingId).changes, 1);
		try {
			await assert.rejects(session.readProjectBundle(request.projectId), /freeze body set is incomplete|managed body identity changed/u);
			await assert.rejects(session.readBodyChunk(request), /managed body identity changed/u);
		} finally {
			update.run(original, body.bindingId);
		}
		assert.deepEqual(await session.readProjectBundle(request.projectId), source);
		assert.deepEqual(Buffer.from(await session.readBodyChunk(request)), bytes.subarray(0, 4));
	}
});

for (const cancelFirst of [true, false]) {
	void test(`native PCM authentication survives another session closing ${cancelFirst ? 'before' : 'after'} the read completes`,
		{ timeout: 10_000 }, async context => {
			const fixture = await publishedFixture(context);
			const { main, session, source, bytes } = fixture;
			const other = main.openSession(createSoundscaperDesktopProjectLibraryHandshake());
			const body = source.bodies[0]!;
			const request = {
				projectId: source.project.projectId, metadataRevision: source.metadataRevision,
				projectRevision: source.project.projectRevision, projectSha256: source.project.sha256, body, length: 4,
			};
			assert.deepEqual(await session.readProjectBundle(request.projectId), source);
			assert.deepEqual(await other.readProjectBundle(request.projectId), source);
			const path = fixture.bodyPath(body.bindingId);
			const probe = await open(path, 'r');
			const prototype = Object.getPrototypeOf(probe) as {
				read(buffer: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesRead: number }>;
			};
			const read = prototype.read;
			await probe.close();
			const gates = Array.from({ length: 2 }, () => ({ reached: deferred<void>(), release: deferred<void>() }));
			const releaseGates = () => { for (const gate of gates) gate.release.resolve(); };
			context.signal.addEventListener('abort', releaseGates, { once: true });
			let verifications = 0;
			const reader = context.mock.method(prototype, 'read', async function (this: FileHandle,
				buffer: Uint8Array, offset: number, length: number, position: number,
			) {
				if (position === 0 && buffer.byteLength === 1024 ** 2
					&& new Error().stack?.includes('inspectSoundscaperDesktopProjectLibraryFile')) {
					const gate = gates[verifications++];
					if (gate) { gate.reached.resolve(); await gate.release.promise; }
				}
				return read.call(this, buffer, offset, length, position);
			});
			const survivor = session.readBodyChunk({ ...request, offset: 0 });
			try {
				await gates[0]!.reached.promise;
				const refused = assert.rejects(other.readBodyChunk({ ...request, offset: 4 }), /session is closed/u);
				await gates[1]!.reached.promise;
				if (!cancelFirst) {
					gates[0]!.release.resolve();
					assert.deepEqual(Buffer.from(await survivor), bytes.subarray(0, 4));
				}
				const closing = other.close();
				gates[1]!.release.resolve();
				await refused;
				await closing;
				if (cancelFirst) {
					gates[0]!.release.resolve();
					assert.deepEqual(Buffer.from(await survivor), bytes.subarray(0, 4));
				}
				assert.deepEqual(Buffer.from(await session.readBodyChunk({ ...request, offset: 8 })), bytes.subarray(8, 12));
				assert.equal(verifications, 2);

				const changed = Buffer.from(bytes);
				changed[0] = 0xff;
				await rename(path, `${path}.saved`);
				await writeFile(path, changed, { flag: 'wx' });
				await assert.rejects(session.readBodyChunk({ ...request, offset: 0 }), /failed SHA-256 snapshot verification/u);
				assert.equal(verifications, 3);
			} finally {
				context.signal.removeEventListener('abort', releaseGates);
				releaseGates();
				await survivor.catch(() => undefined);
				await other.close();
				reader.mock.restore();
			}
		});
}

void test('native PCM ranges reuse prepared database identity checks while reading live values', async context => {
	const { main, root, paths, session, source, bytes } = await publishedFixture(context);
	assert.deepEqual(await session.readProjectBundle(source.project.projectId), source);
	const body = source.bodies[0];
	assert.ok(body);
	const length = 65_540;
	assert.equal(bytes.length, 16 * length);
	const request = {
		projectId: source.project.projectId, metadataRevision: source.metadataRevision, projectRevision: source.project.projectRevision,
		projectSha256: source.project.sha256, body, offset: 0, length,
	};
	const prepare = context.mock.method(DatabaseSync.prototype, 'prepare');
	const checks = () => prepare.mock.calls.map(({ arguments: [sql] }) => sql.trim())
		.filter(sql => sql === 'PRAGMA application_id' || sql === 'PRAGMA user_version');
	for (let offset = 0; offset < bytes.length; offset += length) {
		const range = await session.readBodyChunk({ ...request, offset });
		assert.deepEqual(Buffer.from(range), bytes.subarray(offset, offset + length));
	}
	assert.deepEqual(checks(), []);
	{
		using database = new DatabaseSync(paths.databasePath);
		for (const [name, installed] of [
			['application_id', DESKTOP_PROJECT_LIBRARY_APPLICATION_ID], ['user_version', DESKTOP_PROJECT_LIBRARY_DATABASE_VERSION],
		] as const) {
			database.exec(`PRAGMA ${name} = ${String(installed + 1)}`);
			try {
				await assert.rejects(session.readBodyChunk(request), /database identity is invalid/u);
			} finally {
				database.exec(`PRAGMA ${name} = ${String(installed)}`);
			}
			assert.deepEqual(Buffer.from(await session.readBodyChunk(request)), bytes.subarray(0, length));
		}
	}
	assert.deepEqual(checks(), []);
	await main.close();
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const reopened = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath: root, handshake, onLeaseLost: () => undefined, testControl: null,
		owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-reopened-freeze' },
	});
	try {
		const replacement = reopened.openSession(handshake);
		assert.deepEqual(Buffer.from(await replacement.readBodyChunk(request)), bytes.subarray(0, length));
		assert.deepEqual(checks(), ['PRAGMA application_id', 'PRAGMA user_version']);
	} finally {
		await reopened.close();
	}
});

void test('Soundscaper database identity follows a reopened SQLite connection', () => {
	using database = new DatabaseSync(':memory:');
	initializeSoundscaperDesktopProjectLibraryDatabase(database);
	assertSoundscaperDesktopProjectLibraryDatabaseIdentity(database);
	database.close();
	assert.throws(() => assertSoundscaperDesktopProjectLibraryDatabaseIdentity(database), /database is not open/u);
	database.open();

	assert.throws(() => assertSoundscaperDesktopProjectLibraryDatabaseIdentity(database), /database identity is invalid/u);
	initializeSoundscaperDesktopProjectLibraryDatabase(database);
	assertSoundscaperDesktopProjectLibraryDatabaseIdentity(database);
});

void test('native Save prepares each Freeze ownership statement once per transaction', async context => {
	const bodyCount = 48;
	const prepare = context.mock.method(DatabaseSync.prototype, 'prepare');
	const statementCounts = () => {
		const sql = prepare.mock.calls.map(({ arguments: [query] }) => query.trim());
		return {
			lookups: sql.filter(query => query === 'SELECT * FROM managed_bodies WHERE body_id = ?').length,
			bodyInserts: sql.filter(query => query.startsWith('INSERT INTO managed_bodies (')).length,
			ownerInserts: sql.filter(query => query.startsWith('INSERT INTO project_revision_bodies')).length,
		};
	};
	const fixture = await publishedFixture(context, bodyCount);
	assert.equal(fixture.source.bodies.length, bodyCount);
	const initialStatements = statementCounts();
	prepare.mock.resetCalls();
	const publicationId = await beginTitleEdit(fixture);
	const saved = await fixture.session.finishPublication({ publicationId });
	assert.equal(saved.project.name, 'Edited title');
	assert.deepEqual(saved.bodies, fixture.source.bodies);
	assert.deepEqual(await fixture.session.readProjectBundle(saved.project.projectId), saved);
	assert.deepEqual([initialStatements, statementCounts()], [
		{ lookups: 1, bodyInserts: 1, ownerInserts: 1 },
		{ lookups: 1, bodyInserts: 0, ownerInserts: 1 },
	]);
});

void test('native Save rolls back revision ownership when a later Freeze descriptor conflicts', async context => {
	const fixture = await publishedFixture(context, 3);
	const { project, bodies } = fixture.source;
	const conflict = bodies[1];
	assert.ok(conflict);
	using database = new DatabaseSync(fixture.paths.databasePath);
	const updateSource = database.prepare('UPDATE managed_bodies SET source_id = ? WHERE body_id = ?');
	assert.equal(updateSource.run('different-source', conflict.bindingId).changes, 1);
	try {
		const publicationId = await beginTitleEdit(fixture);
		await assert.rejects(fixture.session.finishPublication({ publicationId }), /managed body identity conflicts/u);
		assert.deepEqual(await fixture.session.readProjectBundle(project.projectId), fixture.source);
		const nextRevision = project.projectRevision + 1;
		assert.equal(database.prepare('SELECT 1 FROM project_revisions WHERE project_id = ? AND project_revision = ?')
			.get(project.projectId, nextRevision), undefined);
		assert.equal(database.prepare('SELECT 1 FROM project_revision_bodies WHERE project_id = ? AND project_revision = ?')
			.get(project.projectId, nextRevision), undefined);
	} finally {
		updateSource.run(conflict.sourceId, conflict.bindingId);
	}
});

async function beginTitleEdit(fixture: Awaited<ReturnType<typeof publishedFixture>>): Promise<string> {
	const { source, session } = fixture;
	const project = JSON.parse(source.document) as ReturnType<typeof createSoundscaperProject>;
	const publicationId = '3'.repeat(48);
	const admission = await session.beginPublication({
		publicationId, expectedMetadataRevision: source.metadataRevision,
		expectedProject: { projectRevision: source.project.projectRevision, projectSha256: source.project.sha256 },
		project: { ...project, revision: project.revision + 1, title: 'Edited title' }, bodies: source.bodies,
	});
	assert.deepEqual(admission.requiredBodyIndexes, []);
	return publicationId;
}

async function publishedFixture(context: TestContext, bodyCount = 1) {
	const frameCount = bodyCount === 1 ? 262_144 : 4;
	const chunkFrames = bodyCount === 1 ? 16_384 : 4;
	const chunkBytes = 4 + chunkFrames * 4;
	const bytes = Buffer.alloc((frameCount / chunkFrames) * chunkBytes);
	for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
		bytes.writeUInt32LE(chunkFrames, offset);
		bytes.writeFloatLE(0.125, offset + 4);
	}
	const sha256 = hash(bytes);
	const media = Array.from({ length: bodyCount }, (_, index) => {
		const input = createAudioSource({ id: `input-${index}`, frameCount, channelCount: 1 });
		const render = createAudioSource({ ...input, id: `frozen-${index}`, storageKey: `frozen-body-${index}`, chunkFrames, contentSha256: sha256 });
		const clip = createAudioClip({ id: `clip-${index}`, sourceId: input.id, durationFrames: frameCount });
		const track = createAudioTrack({ id: `track-${index}`, clipIds: [clip.id] });
		return { input, render, clip, track: { ...track, audioFreeze: { schemaVersion: 1, capturePosition: 'post-insert-pre-strip',
			derivedSourceId: render.id, renderStartFrame: 0, renderFrameCount: frameCount, inputDigestSha256: sha256,
			rackDigestSha256: sha256, automationDigestSha256: sha256, freshnessDigestSha256: sha256 } } } as const;
	});
	const project = createSoundscaperProject({
		id: 'duplicate-freeze-original', sources: media.flatMap(({ input, render }) => [input, render]),
		clips: media.map(({ clip }) => clip), tracks: media.map(({ track }) => track),
		sequences: [{ id: 'main-sequence', trackIds: media.map(({ track }) => track.id) }],
		primarySequenceId: 'main-sequence',
	});
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-duplicate-freeze-'));
	const paths = createSoundscaperDesktopProjectLibraryPaths(root);
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const stageRoot = join(paths.libraryRoot, 'stage');
	let duplicating = false;
	let staged: ReturnType<typeof fileIdentity> | null | undefined;
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath: root, handshake, onLeaseLost: () => undefined,
		owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-duplicate-freeze' },
		testControl: { leaseTtlMs: 30_000, renewIntervalMs: 10_000, checkpoint(phase: string) {
			if (phase !== 'prepared' || !duplicating) return;
			const file = readdirSync(stageRoot).find(name => name.endsWith('-0001.stage'));
			staged = file ? fileIdentity(join(stageRoot, file)) : null;
		} },
	}).catch(async (error: unknown) => {
		await rm(root, { recursive: true, force: true }).catch(() => undefined);
		throw error;
	});
	context.after(async () => {
		try { await main.close(); } finally { await rm(root, { recursive: true, force: true }); }
	});
	const session = main.openSession(handshake);
	const publicationId = '1'.repeat(48);
	const bodies = createSoundscaperDesktopProjectLibraryTransferBodies(project, hash(JSON.stringify(project)));
	const descriptor = bodies[0];
	assert.ok(descriptor);
	assert.equal(descriptor.byteLength, bytes.length);
	const admission = await session.beginPublication({ publicationId, expectedMetadataRevision: 0, expectedProject: null, project, bodies });
	assert.deepEqual(admission.requiredBodyIndexes, media.map((_, index) => index));
	for (const bodyIndex of admission.requiredBodyIndexes) {
		await session.writePublicationChunk({ publicationId, bodyIndex, offset: 0, bytes });
	}
	const source = await session.finishPublication({ publicationId });
	return { main, root, paths, session, source, bytes, bindingId: descriptor.bindingId,
		bodyPath: (bindingId: string) => join(paths.managedMediaRoot, freezeRelativeFileForSoundscaperDesktopLibraryBinding(bindingId)),
		async duplicate() {
			duplicating = true;
			const duplicate = await session.duplicateProject({
				sourceProjectId: project.id, copyProjectId: 'duplicate-freeze-copy', title: 'Duplicate', timestamp: project.updatedAt,
				duplicateOperationId: '2'.repeat(48), expectedMetadataRevision: source.metadataRevision,
				expectedSource: { projectRevision: source.project.projectRevision, projectSha256: source.project.sha256 },
			});
			assert.equal((await session.readProjectBundle(duplicate.project.projectId))?.project.sha256, duplicate.project.sha256);
			assert.notEqual(staged, undefined, 'Duplicate must reach the prepared checkpoint');
			return { duplicate, staged };
		},
	};
}

async function installLegacyBinding(fixture: Awaited<ReturnType<typeof publishedFixture>>) {
	const { project, bodies } = fixture.source;
	const descriptor = bodies[0];
	assert.ok(descriptor);
	const legacy = createLegacySoundscaperDesktopLibraryFreezeMediaBinding(project.projectId,
		JSON.stringify([descriptor.sourceId, descriptor.storageKey]), project.projectRevision, project.sha256);
	const legacyPath = fixture.bodyPath(legacy.id);
	await mkdir(dirname(legacyPath), { recursive: true });
	await rename(fixture.bodyPath(descriptor.bindingId), legacyPath);
	using database = new DatabaseSync(fixture.paths.databasePath);
	const { row, metadata } = readSoundscaperDesktopProjectLibraryMetadataSnapshot(database);
	const legacyMetadata = encodeSoundscaperDesktopProjectLibraryMetadataRow({
		...metadata, media: [{ ...legacy, byteLength: descriptor.byteLength, sha256: descriptor.sha256 }],
	}, row.publishedAtMs);
	database.exec('BEGIN IMMEDIATE');
	database.prepare(`INSERT INTO managed_bodies SELECT ?, kind, encoding, ?, source_id, storage_key, ?,
		mime_type, byte_length, sha256, ?, state, published_at_ms FROM managed_bodies WHERE body_id = ?`)
		.run(legacy.id, legacy.id, legacy.relativeFile, JSON.stringify({ ...descriptor, bindingId: legacy.id }), descriptor.bindingId);
	database.prepare('UPDATE project_revision_bodies SET body_id = ? WHERE body_id = ?').run(legacy.id, descriptor.bindingId);
	database.prepare('DELETE FROM managed_bodies WHERE body_id = ?').run(descriptor.bindingId);
	database.prepare('UPDATE library_metadata SET json = ?, digest = ? WHERE singleton = 1').run(legacyMetadata.json, legacyMetadata.digest);
	database.exec('COMMIT');
	return legacy.id;
}

function fileIdentity(path: string) {
	const { dev, ino, size } = statSync(path);
	return { dev, ino, size };
}

function hash(bytes: string | Buffer) {
	return createHash('sha256').update(bytes).digest('hex');
}

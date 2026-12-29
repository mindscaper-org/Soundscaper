/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash, type Hash } from 'node:crypto';
import filesystem from 'node:fs/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setImmediate as waitForImmediate } from 'node:timers/promises';

import {
	createSoundscaperDesktopProjectLibraryHandshake,
	createSoundscaperDesktopProjectLibraryPaths,
} from '../desktop/soundscaper-project-library-contract.ts';
import { SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS, registerSoundscaperDesktopProjectLibraryMainIpc } from '../desktop/soundscaper-project-library-main-ipc.ts';
import { createSoundscaperDesktopProjectLibraryMainPreloadBridge } from '../desktop/soundscaper-project-library-main-preload.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { encodeSoundscaperDesktopProjectLibraryMetadataRow } from '../desktop/soundscaper-project-library-persistence-codecs.ts';
import type { SoundscaperDesktopProjectLibraryPublicationCheckpoint } from '../desktop/soundscaper-project-library-publication-contract.ts';
import { readSoundscaperDesktopProjectLibraryMetadataSnapshot } from '../desktop/soundscaper-project-library-publication-persistence.ts';
import {
	prepareSoundscaperDesktopProjectLibraryPublicationBeginRequest,
	SoundscaperDesktopAdmittedPublicationProject,
	validateSoundscaperDesktopProjectLibraryPublicationBeginRequest,
	validateSoundscaperDesktopProjectLibraryPublicationChunkRequest,
} from '../desktop/soundscaper-project-library-publication-transport.ts';
import { MAXIMUM_SOUNDSCAPER_TRANSFER_CHUNK_BYTES, validateSoundscaperDesktopProjectLibraryTransferBundle } from '../desktop/soundscaper-project-library-transfer-contract.ts';
import { SoundscaperDesktopProjectLibraryTransferService } from '../desktop/soundscaper-project-library-transfer-service.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { deferred } from './helpers/async-test-control.ts';

test('publication chunk admission refuses oversized buffers before copying them', (context) => {
	const bytes = new ArrayBuffer(MAXIMUM_SOUNDSCAPER_TRANSFER_CHUNK_BYTES + 2);
	const bufferSlice = context.mock.method(ArrayBuffer.prototype, 'slice', ArrayBuffer.prototype.slice);
	const viewSlice = context.mock.method(Uint8Array.prototype, 'slice', Uint8Array.prototype.slice);
	const request = { publicationId: '1'.repeat(48), bodyIndex: 0, offset: 0 };
	for (const buffer of [bytes, new Uint8Array(bytes, 1)]) {
		assert.throws(() => validateSoundscaperDesktopProjectLibraryPublicationChunkRequest({
			...request, bytes: buffer,
		}), /chunk exceeds its byte limit/u);
	}
	assert.equal(bufferSlice.mock.callCount(), 0);
	assert.equal(viewSlice.mock.callCount(), 0);

	const smallView = new Uint8Array(bytes, 1, 2);
	smallView.set([7, 42]);
	const admitted = validateSoundscaperDesktopProjectLibraryPublicationChunkRequest({
		...request, bytes: smallView,
	});
	smallView.fill(0);
	assert.deepEqual(admitted.bytes, Uint8Array.of(7, 42));
});

test('an early Finish call does not retire a pending publication admission', async (context) => {
	const { main, session } = await openPublicationFixture(context);
	const publicationId = '2'.repeat(48);
	const project = createSoundscaperProject({ id: 'early-finish-project', title: 'Early finish project' });
	const beginning = session.beginPublication({
		publicationId, expectedMetadataRevision: 0, expectedProject: null, project, bodies: [],
	});
	await assert.rejects(session.finishPublication({ publicationId }), /publication has not been admitted/u);
	assert.equal((await beginning).publicationId, publicationId);
	assert.equal((await session.finishPublication({ publicationId })).project.projectId, project.id);
	assert.equal(main.snapshot().activePublication, false);
});

test('Finish returns the already-authenticated publication document', async (context) => {
	const publicationId = '4'.repeat(48);
	const project = createSoundscaperProject({ id: 'finish-document-project', title: 'Finish document' });
	const document = JSON.stringify(project);
	const encode = context.mock.method(TextEncoder.prototype, 'encode', TextEncoder.prototype.encode);
	const encodingCount = () => encode.mock.calls.filter(({ arguments: [value] }) => value === document).length;
	let encodedAtCommit = -1;
	const { session } = await openPublicationFixture(context, (phase) => {
		if (phase === 'complete') encodedAtCommit = encodingCount();
	});
	const admission = await session.beginPublication({
		publicationId, expectedMetadataRevision: 0, expectedProject: null, project, bodies: [],
	});

	const finished = await session.finishPublication({ publicationId });
	assert.equal(finished.project.projectId, project.id);
	assert.equal(finished.project.id, admission.projectEntryId);
	assert.equal(finished.document, document);
	assert.ok(encodedAtCommit >= 0);
	assert.equal(encodingCount(), encodedAtCommit, 'main should not re-encode the document after committing it');
});

test('native Save plans the detached Begin document without serializing and cloning it again', async context => {
	const { session } = await openPublicationFixture(context);
	const previous = createSoundscaperProject({
		id: 'native-planner-snapshot', title: 'Base', metadata: { comments: '音形.wav · '.repeat(4_096) },
	});
	const initialId = 'a'.repeat(48);
	await session.beginPublication({ publicationId: initialId, expectedMetadataRevision: 0, expectedProject: null, project: previous, bodies: [] });
	const initial = await session.finishPublication({ publicationId: initialId });
	const writeFence = await session.claimProjectWriteFence(previous.id);
	let updated = applySoundscaperProjectCommand(previous, { type: 'project/rename', title: 'Changed' });
	for (let index = 0; index < 16; index += 1) {
		updated = applySoundscaperProjectCommand(updated, { type: 'project/snapshot-create', id: `take-${String(index)}`,
			name: `Saved Take ${String(index)}`, createdAt: '2026-12-01T10:00:00.000Z' });
	}
	const document = JSON.stringify(updated);
	const stringify = JSON.stringify;
	const parse = JSON.parse;
	const serializations = { admission: 0, planning: 0 };
	const parses = { admission: 0, planning: 0 };
	const countDocument = (value: unknown, counts: typeof parses): void => {
		if (value !== document) return;
		const stack = new Error().stack;
		if (stack?.includes('prepareSoundscaperDesktopProjectLibraryPublicationBeginRequest')) counts.admission += 1;
		if (stack?.includes('planSoundscaperDesktopProjectLibraryPublication')) counts.planning += 1;
	};
	context.mock.method(JSON, 'stringify', (...args: unknown[]) => {
		const result: unknown = Reflect.apply(stringify, JSON, args);
		countDocument(result, serializations);
		return result;
	});
	context.mock.method(JSON, 'parse', (value: string, reviver?: Parameters<typeof parse>[1]): unknown => {
		countDocument(value, parses);
		return parse(value, reviver) as unknown;
	});
	const values = Object.values;
	let copiedArrays = 0;
	let copiedElements = 0;
	const observed = context.mock.method(Object, 'values', (value: object): unknown[] => {
		if (Array.isArray(value) && new Error().stack?.includes('at freezePublicationProject')) {
			copiedArrays++;
			copiedElements += value.length;
		}
		return values(value) as unknown[];
	});
	const publicationId = 'b'.repeat(48);
	const callerProject = { ...updated, metadata: { ...updated.metadata } };
	const beginning = session.beginPublication({ publicationId, expectedMetadataRevision: initial.metadataRevision,
		expectedProject: { projectRevision: initial.project.projectRevision, projectSha256: initial.project.sha256 },
		project: callerProject, bodies: [], writeFence, expectedDocument: previous,
	});
	callerProject.title = 'Mutation after Begin';
	Object.assign(callerProject.metadata, { comments: 'Changed after async admission' });
	await beginning.finally(() => observed.mock.restore());
	const committed = await session.finishPublication({ publicationId });
	assert.equal(committed.document, document);
	assert.deepEqual(await session.readProjectBundle(previous.id), committed);
	assert.deepEqual(serializations, { admission: 1, planning: 0 });
	assert.deepEqual(parses, { admission: 1, planning: 1 });
	assert.deepEqual({ copiedArrays, copiedElements }, { copiedArrays: 0, copiedElements: 0 });
	const beforeUnchanged = await session.listProjects();
	assert.equal(await session.checkProjectWriteFence({ projectId: previous.id, writeFence, expectedDocument: updated }), true);
	assert.deepEqual(await session.listProjects(), beforeUnchanged);
});

test('native publication proof binds the immutable detached snapshot without changing the wire request', () => {
	const original = createSoundscaperProject({ id: 'planner-proof', metadata: { comments: 'Exact' } });
	const project = applySoundscaperProjectCommand(original, { type: 'project/snapshot-create', id: 'take-1',
		name: 'Saved Take', createdAt: '2026-12-01T10:00:00.000Z' });
	const value = { publicationId: 'b'.repeat(48), expectedMetadataRevision: 0, expectedProject: null, project, bodies: [] };
	const { request, projectSnapshot } = prepareSoundscaperDesktopProjectLibraryPublicationBeginRequest(value);
	const wire = validateSoundscaperDesktopProjectLibraryPublicationBeginRequest(value);
	assert.deepEqual(request, wire);
	assert.notEqual(projectSnapshot.project, project);
	const snapshots: unknown = projectSnapshot.project.metadata.sessionSnapshots;
	assert.ok(Array.isArray(snapshots));
	assert.equal(Reflect.set(snapshots, 'length', 0), false);
	assert.equal(Reflect.set(snapshots[0] as object, 'name', 'Different'), false);
	assert.equal(Reflect.set(projectSnapshot.project.metadata, 'comments', 'Different'), false);
	assert.equal(SoundscaperDesktopAdmittedPublicationProject.forProject(projectSnapshot, request.project).document, JSON.stringify(project));
	assert.throws(() => SoundscaperDesktopAdmittedPublicationProject.forProject(projectSnapshot, wire.project),
		/changed its admitted project snapshot/u);
	assert.throws(() => SoundscaperDesktopAdmittedPublicationProject.forProject({ project: request.project }, request.project),
		/changed its admitted project snapshot/u);
});

test('native Duplicate only serializes and hashes the copy for publication', async context => {
	const { session, databasePath, projectsRoot } = await openPublicationFixture(context);
	const project = createSoundscaperProject({ id: 'large-duplicate-source', title: 'Source project',
		metadata: { comments: '音形.wav · '.repeat(65_536) } });
	const publicationId = 'c'.repeat(48);
	await session.beginPublication({ publicationId, expectedMetadataRevision: 0, expectedProject: null, project, bodies: [] });
	const original = await session.finishPublication({ publicationId });
	const request = {
		sourceProjectId: project.id, copyProjectId: 'large-duplicate-copy', title: 'Independent copy',
		timestamp: '2025-02-01T12:00:00.000Z', duplicateOperationId: 'd'.repeat(48), expectedMetadataRevision: original.metadataRevision,
		expectedSource: { projectRevision: original.project.projectRevision, projectSha256: original.project.sha256 },
	};
	const expectedText = JSON.stringify({ ...project, id: request.copyProjectId, title: request.title,
		createdAt: request.timestamp, updatedAt: request.timestamp, revision: 0 });
	const expectedSha = createHash('sha256').update(expectedText).digest('hex');
	let serializations = 0;
	let bytesHashedBeforePlanning = 0;
	const stringify = JSON.stringify;
	const observeText = context.mock.method(JSON, 'stringify', (...args: unknown[]) => {
		const result: unknown = Reflect.apply(stringify, JSON, args);
		if (result === expectedText) serializations++;
		return result;
	});
	const hashPrototype = Object.getPrototypeOf(createHash('sha256')) as Hash;
	const update = hashPrototype.update;
	const observeHash = context.mock.method(hashPrototype, 'update', function(this: Hash, ...args: unknown[]) {
		if (args[0] === expectedText) bytesHashedBeforePlanning += Buffer.byteLength(expectedText);
		return Reflect.apply(update, this, args) as Hash;
	});
	const copy = await session.duplicateProject(request).finally(() => { observeText.mock.restore(); observeHash.mock.restore(); });
	assert.equal(copy.document, expectedText);
	assert.equal(copy.project.sha256, expectedSha);
	assert.equal(copy.project.byteLength, Buffer.byteLength(expectedText));
	assert.notEqual(copy.project.id, original.project.id);
	assert.deepEqual(copy.bodies, []);
	assert.deepEqual(await session.readProjectBundle(project.id), { ...original, metadataRevision: copy.metadataRevision });
	assert.deepEqual(await session.readProjectBundle(request.copyProjectId), copy);
	assert.deepEqual(await filesystem.readFile(join(projectsRoot, copy.project.metadataFile)), Buffer.from(expectedText));
	using database = new DatabaseSync(databasePath);
	const stored = database.prepare('SELECT document_json, project_sha256 FROM project_revisions WHERE project_id = ?').get(request.copyProjectId);
	assert.equal(stored?.document_json, expectedText);
	assert.equal(stored?.project_sha256, expectedSha);
	await assert.rejects(session.duplicateProject({
		...request, copyProjectId: 'refused-duplicate-copy', expectedMetadataRevision: copy.metadataRevision,
		expectedSource: { ...request.expectedSource, projectSha256: '0'.repeat(64) },
	}), /duplication source failed its exact project compare-and-swap/u);
	assert.equal(await session.readProjectBundle('refused-duplicate-copy'), null);
	assert.deepEqual({ serializations, bytesHashedBeforePlanning }, { serializations: 1, bytesHashedBeforePlanning: 0 });
});

test('Finish authenticates the persisted publication document once', async context => {
	const { session } = await openPublicationFixture(context);
	const project = createSoundscaperProject({ id: 'journal-document', metadata: { comments: '音形.wav · '.repeat(65_536) } });
	const document = JSON.stringify(project);
	const sha256 = createHash('sha256').update(document).digest('hex');
	let encodes = 0;
	let hashes = 0;
	const encode = TextEncoder.prototype.encode;
	context.mock.method(TextEncoder.prototype, 'encode', function(this: TextEncoder, input?: string) {
		if (input === document && new Error().stack?.includes('parsePublicationRow')) encodes += 1;
		return encode.call(this, input);
	});
	const hashPrototype = Object.getPrototypeOf(createHash('sha256')) as Hash;
	const digest = hashPrototype.digest;
	context.mock.method(hashPrototype, 'digest', function(this: Hash, ...args: unknown[]) {
		const result: unknown = Reflect.apply(digest, this, args);
		if (result === sha256 && new Error().stack?.includes('parsePublicationRow')) hashes += 1;
		return result;
	});
	const publicationId = 'c'.repeat(48);
	await session.beginPublication({ publicationId, expectedMetadataRevision: 0, expectedProject: null, project, bodies: [] });
	const committed = await session.finishPublication({ publicationId });
	assert.equal(committed.document, document);
	assert.equal(committed.project.sha256, sha256);
	assert.deepEqual(await session.readProjectBundle(project.id), committed);
	assert.deepEqual({ encodes, hashes }, { encodes: 1, hashes: 1 });
});

for (const damage of ['document digest', 'byte length'] as const) {
	test(`Finish refuses a publication journal with an incorrect ${damage}`, async context => {
		const project = createSoundscaperProject({ id: 'damaged-journal', metadata: { comments: '音形-control' } });
		const document = JSON.stringify(project);
		const changedDocument = document.replace('音形-control', '音形-changed');
		const byteLength = Buffer.byteLength(document);
		assert.notEqual(changedDocument, document);
		assert.equal(Buffer.byteLength(changedDocument), byteLength);
		let path = '';
		const updateJournal = (value: string, length: number) => {
			using database = new DatabaseSync(path);
			const update = database.prepare(`
				UPDATE publication_journal SET project_json = ?, project_byte_length = ? WHERE state = 'materialized'
			`);
			assert.equal(update.run(value, length).changes, 1);
		};
		const { session, databasePath } = await openPublicationFixture(context, phase => {
			if (phase !== 'materialized') return;
			if (damage === 'document digest') updateJournal(changedDocument, byteLength);
			else updateJournal(document, byteLength + 1);
		});
		path = databasePath;
		const publicationId = 'd'.repeat(48);
		await session.beginPublication({ publicationId, expectedMetadataRevision: 0, expectedProject: null, project, bodies: [] });
		try {
			await assert.rejects(session.finishPublication({ publicationId }), /publication project journal integrity is invalid/u);
			assert.equal(await session.readProjectBundle(project.id), null);
			using database = new DatabaseSync(path);
			assert.equal(database.prepare('SELECT revision FROM library_metadata').get()?.revision, 0);
			assert.equal(database.prepare('SELECT state FROM publication_journal').get()?.state, 'materialized');
		} finally {
			updateJournal(document, byteLength);
		}
	});
}

test('native bundle reads hash Unicode project documents once and refuse same-length file changes', { timeout: 15_000 }, async context => {
	const { main, session, projectsRoot, databasePath } = await openPublicationFixture(context);
	const readLimit = 1024 * 1024;
	const scalar = '🎵';
	const template = createSoundscaperProject({ id: 'native-bundle-hash', metadata: { comments: scalar } });
	const prefixLength = Buffer.from(JSON.stringify(template)).indexOf(scalar);
	assert.ok(prefixLength >= 0);
	const project = { ...template, metadata: { ...template.metadata,
		comments: `${'x'.repeat(readLimit - prefixLength - 2)}${scalar}${'αβγδ'.repeat(65_536)}`,
	} };
	const publicationId = '5'.repeat(48);
	await session.beginPublication({ publicationId, expectedMetadataRevision: 0, expectedProject: null, project, bodies: [] });
	const committed = await session.finishPublication({ publicationId });
	const projectPath = join(projectsRoot, committed.project.metadataFile);
	assert.equal(Buffer.from(committed.document).indexOf(scalar), readLimit - 2);
	const handle = await filesystem.open(projectPath, 'r');
	const readPrototype = Object.getPrototypeOf(handle) as {
		read(buffer: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesRead: number }>;
	};
	await handle.close();
	const readOriginal = readPrototype.read;
	const heldBuffer = deferred<Uint8Array>();
	const resumeRead = deferred<void>();
	context.after(() => resumeRead.resolve());
	let holdNextRead = false;
	const read = context.mock.method(readPrototype, 'read', function (this: unknown, buffer: Uint8Array, offset: number, length: number, position: number) {
		const requested = position < readLimit ? Math.min(length, readLimit - position) : length;
		if (holdNextRead) {
			holdNextRead = false;
			heldBuffer.resolve(buffer);
			return resumeRead.promise.then(() => readOriginal.call(this, buffer, offset, requested, position));
		}
		return readOriginal.call(this, buffer, offset, requested, position);
	});
	const decode = context.mock.method(TextDecoder.prototype, 'decode');
	const hashPrototype = Object.getPrototypeOf(createHash('sha256')) as Hash;
	const digest = context.mock.method(hashPrototype, 'digest');
	const encode = context.mock.method(TextEncoder.prototype, 'encode');
	for (let index = 0; index < 6; index += 1) assert.deepEqual(await session.readProjectBundle(project.id), committed);
	const targets = new Set(read.mock.calls.map(({ arguments: [buffer] }) => buffer));
	assert.equal(targets.size, 1);
	assert.ok([...targets].every(buffer => buffer.byteLength <= readLimit), 'reuse one bounded buffer across reads');
	assert.ok(read.mock.calls.some(({ arguments: [, , , position] }) => position === readLimit));
	const decoderInputs = decode.mock.calls.flatMap(({ arguments: [input] }) => ArrayBuffer.isView(input) ? [input] : []);
	assert.ok(decoderInputs.length >= 2);
	assert.equal(decoderInputs.reduce((size, input) => size + input.byteLength, 0), committed.project.byteLength);
	assert.ok(decoderInputs.every(input => input.byteLength <= readLimit), 'decode bounded byte segments');
	assert.equal(digest.mock.calls.filter(({ result }) => result === committed.project.sha256).length, 6);
	assert.equal(encode.mock.calls.filter(({ arguments: [value] }) => value === committed.document).length, 0);

	assert.deepEqual(validateSoundscaperDesktopProjectLibraryTransferBundle(committed, project.id), committed);
	assert.equal(digest.mock.calls.filter(({ result }) => result === committed.project.sha256).length, 7);

	holdNextRead = true;
	const first = session.readProjectBundle(project.id);
	const other = main.openSession(createSoundscaperDesktopProjectLibraryHandshake());
	try {
		const occupied = await Promise.race([heldBuffer.promise, first.then(() => assert.fail('Expected a pending file read.'))]);
		const previousReadCalls = read.mock.callCount();
		assert.deepEqual(await other.readProjectBundle(project.id), committed);
		const concurrentBuffers = new Set(read.mock.calls.slice(previousReadCalls).map(({ arguments: [buffer] }) => buffer));
		assert.equal(concurrentBuffers.size, 1);
		assert.equal(concurrentBuffers.has(occupied), false);
	} finally { resumeRead.resolve(); }
	assert.deepEqual(await first, committed);

	const changed = committed.document.replace('αβγδ', 'χβγδ');
	assert.equal(Buffer.byteLength(changed), committed.project.byteLength);
	assert.throws(() => validateSoundscaperDesktopProjectLibraryTransferBundle({ ...committed, document: changed }, project.id),
		/document byte length or digest changed/u);
	using database = new DatabaseSync(databasePath);
	const updateText = database.prepare('UPDATE project_revisions SET document_json = ? WHERE project_id = ? AND project_revision = ?');
	updateText.run(changed, project.id, committed.project.projectRevision);
	await assert.rejects(session.readProjectBundle(project.id), /project file disagrees with its immutable revision/u);
	updateText.run(committed.document, project.id, committed.project.projectRevision);
	assert.deepEqual(await session.readProjectBundle(project.id), committed);
	const { metadata } = readSoundscaperDesktopProjectLibraryMetadataSnapshot(database);
	let document: unknown = { text: changed, byteLength: committed.project.byteLength, sha256: committed.project.sha256 };
	const transfer = SoundscaperDesktopProjectLibraryTransferService.create({
		host: {
			readProjectBundle: () => Promise.resolve({ metadata, document, bodies: [] }),
			readBodyChunk: () => assert.fail('No bodies are available.'),
		},
	}).openSession(createSoundscaperDesktopProjectLibraryHandshake());
	await assert.rejects(transfer.readProjectBundle(project.id), /must be JSON text/u);
	document = changed;
	await assert.rejects(transfer.readProjectBundle(project.id), /document byte length or digest changed/u);

	const originalStat = await filesystem.stat(projectPath);
	await filesystem.writeFile(projectPath, changed);
	await filesystem.utimes(projectPath, originalStat.atime, originalStat.mtime);
	await assert.rejects(session.readProjectBundle(project.id), /immutable file failed SHA-256 snapshot verification/u);
});

for (const damage of ['invalid UTF-8', 'truncated UTF-8', 'leading BOM'] as const) {
	test(`native bundle reads reject a persisted document with ${damage}`, async context => {
		const { session, projectsRoot, databasePath } = await openPublicationFixture(context);
		const marker = 'all project text must be valid UTF-8';
		const project = createSoundscaperProject({ id: 'native-bundle-encoding', metadata: { comments: marker } });
		const publicationId = '6'.repeat(48);
		await session.beginPublication({ publicationId, expectedMetadataRevision: 0, expectedProject: null, project, bodies: [] });
		const committed = await session.finishPublication({ publicationId });
		const encoded = Buffer.from(committed.document);
		const bytes = damage === 'leading BOM' ? Buffer.from(`\ufeff${committed.document}`)
			: damage === 'truncated UTF-8' ? Buffer.concat([encoded, Buffer.of(0xe2, 0x82)]) : encoded;
		if (damage === 'invalid UTF-8') {
			const offset = bytes.indexOf(marker);
			assert.ok(offset >= 0);
			bytes[offset] = 0xff;
		}
		const sha256 = createHash('sha256').update(bytes).digest('hex');
		const metadataFile = `${committed.project.id}/${committed.project.projectRevision}-${sha256}.json`;
		await filesystem.writeFile(join(projectsRoot, metadataFile), bytes);
		using database = new DatabaseSync(databasePath);
		const { row, metadata } = readSoundscaperDesktopProjectLibraryMetadataSnapshot(database);
		const next = encodeSoundscaperDesktopProjectLibraryMetadataRow({ ...metadata,
			projects: [{ ...committed.project, byteLength: bytes.byteLength, sha256, metadataFile }],
		}, row.publishedAtMs);
		database.prepare('UPDATE library_metadata SET json = ?, digest = ? WHERE singleton = 1').run(next.json, next.digest);
		database.prepare('UPDATE project_revisions SET relative_file = ?, byte_length = ?, project_sha256 = ? WHERE project_id = ?')
			.run(metadataFile, bytes.byteLength, sha256, project.id);
		await assert.rejects(session.readProjectBundle(project.id), damage === 'leading BOM'
			? /project file disagrees with its immutable revision/u : { code: 'ERR_ENCODING_INVALID_ENCODED_DATA' });
	});
}

test('a publication with no uploaded bodies remains invisible and abortable until Finish', async (context) => {
	const { main, session, libraryRoot, databasePath } = await openPublicationFixture(context);
	const publicationId = 'c'.repeat(48);
	const project = createSoundscaperProject({ id: 'cancel-before-finish', title: 'Cancel before Finish' });
	await session.beginPublication({
		publicationId, expectedMetadataRevision: 0, expectedProject: null, project, bodies: [],
	});

	assert.equal((await session.listProjects()).metadataRevision, 0);
	assert.equal(await session.readProjectBundle(project.id), null);
	{
		using database = new DatabaseSync(databasePath, { readOnly: true });
		assert.equal(database.prepare('SELECT COUNT(*) AS count FROM publication_journal').get()?.count, 0);
	}
	assert.equal(await session.abortPublication({ publicationId }), true);
	assert.equal(main.snapshot().activePublication, false);
	assert.equal(await session.readProjectBundle(project.id), null);
	assert.deepEqual(await filesystem.readdir(join(libraryRoot, 'stage')), []);
});

test('aborting a publication joins its unfinished storage admission', { timeout: 5_000 }, async (context) => {
	const { main, session, libraryRoot } = await openPublicationFixture(context);
	const checking = deferred<void>();
	const continueChecking = deferred<void>();
	const originalLstat = filesystem.lstat;
	let paused = false;
	const stat = context.mock.method(filesystem, 'lstat', async (name: Parameters<typeof originalLstat>[0]) => {
		if (name === libraryRoot && !paused) {
			paused = true;
			checking.resolve();
			await continueChecking.promise;
		}
		return originalLstat(name);
	});
	syncBuiltinESMExports();
	context.after(() => {
		continueChecking.resolve();
		stat.mock.restore();
		syncBuiltinESMExports();
	});

	const publicationId = '3'.repeat(48);
	const beginning = assert.rejects(session.beginPublication({
		publicationId, expectedMetadataRevision: 0, expectedProject: null, bodies: [],
		project: createSoundscaperProject({ id: 'aborted-admission-project', title: 'Aborted admission project' }),
	}), /publication was aborted/u);
	await checking.promise;
	let settled = false;
	const aborting = session.abortPublication({ publicationId }).then((result) => {
		settled = true;
		return result;
	});
	try {
		await waitForImmediate();
		assert.equal(settled, false);
		assert.equal(main.snapshot().activePublication, true);
	} finally {
		continueChecking.resolve();
		await beginning;
		assert.equal(await aborting, true);
	}
	assert.equal(main.snapshot().activePublication, false);
	assert.equal(await session.readProjectBundle('aborted-admission-project'), null);
});

test('preload can retire its native upload after losing Begin and cannot retire another renderer’s upload', async context => {
	const { main } = await openPublicationFixture(context);
	const channels = SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS;
	const handlers = new Map<string, (event: unknown, value?: unknown) => unknown>();
	const registration = registerSoundscaperDesktopProjectLibraryMainIpc({ main,
		handle: (channel: string, handler: (event: unknown, value?: unknown) => unknown) => { handlers.set(channel, handler); },
		removeHandler: (channel: string) => { handlers.delete(channel); },
		ownerFor: (event: unknown) => event,
	});
	const lostReply = new Error('The native Begin reply was lost');
	let dropBeginReply = true;
	const connect = (owner: object) => createSoundscaperDesktopProjectLibraryMainPreloadBridge({
		invoke: async (channel: string, request?: unknown) => {
			const handler = handlers.get(channel);
			assert.ok(handler);
			const result = await handler(owner, request);
			if (channel === channels.beginPublication && dropBeginReply) {
				dropBeginReply = false;
				throw lostReply;
			}
			return result;
		},
	});
	const owner = connect({});
	const other = connect({});
	try {
		await Promise.all([owner.connect(), other.connect()]);
		const publicationId = '8'.repeat(48);
		const project = createSoundscaperProject({ id: 'preload-lost-begin', title: 'Retry after lost Begin' });
		const request = { publicationId, expectedMetadataRevision: 0, expectedProject: null, project, bodies: [] };
		await assert.rejects(owner.beginPublication(request), error => error === lostReply);
		assert.equal(main.snapshot().activePublication, true);
		assert.equal(await owner.abortPublication({ publicationId }), true);
		assert.equal(main.snapshot().activePublication, false);
		assert.equal(await owner.readProjectBundle(project.id), null);
		const admission = await owner.beginPublication(request);
		assert.equal(await other.abortPublication({ publicationId }), false);
		assert.equal(main.snapshot().activePublication, true);
		assert.equal((await owner.finishPublication({ publicationId })).project.id, admission.projectEntryId);
		assert.equal(await owner.abortPublication({ publicationId }), false);
	} finally { await registration.dispose(); }
});

async function openPublicationFixture(
	context: test.TestContext,
	checkpoint: ((phase: SoundscaperDesktopProjectLibraryPublicationCheckpoint) => void) | null = null,
) {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-publication-admission-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath: root, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'early-finish' },
		handshake, onLeaseLost: () => undefined,
		testControl: { checkpoint, leaseTtlMs: 30_000, renewIntervalMs: 10_000 },
	}).catch(async (error: unknown) => {
		await rm(root, { recursive: true, force: true }).catch(() => undefined);
		throw error;
	});
	context.after(async () => {
		try { await main.close(); } finally { await rm(root, { recursive: true, force: true }); }
	});
	const { libraryRoot, projectsRoot, databasePath } = createSoundscaperDesktopProjectLibraryPaths(root);
	return { main, session: main.openSession(handshake), libraryRoot, projectsRoot, databasePath };
}

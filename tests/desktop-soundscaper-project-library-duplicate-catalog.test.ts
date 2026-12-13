/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { SoundscaperDesktopProjectLibraryCatalog } from '../desktop/soundscaper-project-library-catalog.ts';
import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { SoundscaperDesktopProjectLibraryPublicationHost } from '../desktop/soundscaper-project-library-publication-host.ts';
import { readSoundscaperDesktopProjectLibraryMetadataSnapshot } from '../desktop/soundscaper-project-library-publication-persistence.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

test('native Duplicate checks the exact source and destination without walking unrelated catalog rows', async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-duplicate-catalog-'));
	context.after(() => rm(appDataPath, { recursive: true, force: true }));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-duplicate-catalog' },
		onLeaseLost: () => undefined, testControl: null,
	});
	try {
		const session = main.openSession(handshake);
		const source = createSoundscaperProject({ id: 'real-duplicate-source', title: 'The exact native source',
			metadata: { comments: '卓 音é '.repeat(60_000) } });
		const unrelatedSource = { ...source, metadata: { ...source.metadata, comments: '' } };
		const publicationId = 'c'.repeat(48);
		await session.beginPublication({ publicationId, expectedMetadataRevision: 0, expectedProject: null, project: source, bodies: [] });
		const saved = await session.finishPublication({ publicationId });
		using database = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(appDataPath).databasePath);
		const { metadata } = readSoundscaperDesktopProjectLibraryMetadataSnapshot(database);
		const insert = database.prepare(`INSERT INTO project_revisions
			(project_id, project_revision, project_sha256, entry_id, relative_file, byte_length, document_json, published_at_ms)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
		database.exec('BEGIN IMMEDIATE');
		const unrelated = Array.from({ length: 4_095 }, (_, index) => {
			const id = `unrelated-entry-${index}`;
			const projectId = `unrelated-project-${index}`;
			const document = JSON.stringify({ ...unrelatedSource, id: projectId });
			const sha256 = createHash('sha256').update(document).digest('hex');
			const byteLength = Buffer.byteLength(document);
			const metadataFile = `${id}/${saved.project.projectRevision}-${sha256}.json`;
			insert.run(projectId, saved.project.projectRevision, sha256, id, metadataFile, byteLength, document, saved.project.updatedAtMs);
			return { ...saved.project, id, projectId, metadataFile, sha256, byteLength };
		});
		database.exec('COMMIT');
		const writeCatalog = database.prepare('UPDATE library_metadata SET json = ?, digest = ? WHERE singleton = 1');
		const json = JSON.stringify({ ...metadata, projects: [...unrelated, saved.project] });
		writeCatalog.run(json, createHash('sha256').update(json).digest('hex'));

		const observation = observeDuplicateAdmission(context);
		const request = {
			sourceProjectId: source.id, copyProjectId: 'real-duplicate-destination', title: 'The independent native copy',
			timestamp: '2025-02-01T12:00:00.000Z', duplicateOperationId: 'd'.repeat(48), expectedMetadataRevision: saved.metadataRevision,
			expectedSource: { projectRevision: saved.project.projectRevision, projectSha256: saved.project.sha256 },
		};
		try {
			let validations = 0;
			const ownKeys = Reflect.ownKeys;
			const inspect = context.mock.method(Reflect, 'ownKeys', (value: object) => {
				if ('id' in value && value.id === request.copyProjectId
					&& /at readClosedDomainRecord[^\n]*\n\s+at validateSoundscaperProductionProject\b/u.test(new Error().stack ?? '')) validations++;
				return ownKeys(value);
			});
			const copy = await session.duplicateProject(request).finally(() => { inspect.mock.restore(); });
			assert.deepEqual(JSON.parse(copy.document) as unknown, { ...source, id: request.copyProjectId,
				title: request.title, createdAt: request.timestamp, updatedAt: request.timestamp });
			assert.equal(createHash('sha256').update(copy.document).digest('hex'), copy.project.sha256);
			assert.equal(Buffer.byteLength(copy.document), copy.project.byteLength);
			assert.equal(validations, 5);
			context.diagnostic(`${String(copy.project.byteLength)} exact copy bytes with ${String(validations)} document validations`);
			assert.equal(copy.project.projectId, request.copyProjectId);
			assert.equal(copy.project.name, request.title);
			assert.notEqual(copy.project.id, saved.project.id);
			assert.deepEqual(await session.readProjectBundle(request.copyProjectId), copy);
			const repeat = { ...request, expectedMetadataRevision: copy.metadataRevision };
			await assert.rejects(session.duplicateProject(repeat), /destination already exists/u);
			await assert.rejects(session.duplicateProject({
				...repeat, expectedSource: { ...repeat.expectedSource, projectSha256: '0'.repeat(64) },
			}), /duplication source failed its exact project compare-and-swap/u);
			assert.equal(observation.bundleReads(), 2, 'only a successful Duplicate and the explicit reopen read a bundle');
			assert.equal(observation.visits(), 0, 'admission uses the exact catalog index before opening the source file');

			const current = readSoundscaperDesktopProjectLibraryMetadataSnapshot(database);
			const id = 'ambiguous-duplicate-entry';
			const ambiguous = { ...saved.project, id, metadataFile: saved.project.metadataFile.replace(saved.project.id, id) };
			const changed = JSON.stringify({ ...current.metadata, projects: [...current.metadata.projects, ambiguous] });
			writeCatalog.run(changed, createHash('sha256').update(changed).digest('hex'));
			try { await assert.rejects(session.duplicateProject(repeat), /duplicate project identity/u); }
			finally { writeCatalog.run(current.row.json, current.row.digest); }
		} finally { observation.restore(); }
	} finally { await main.close(); }
});

function observeDuplicateAdmission(context: test.TestContext) {
	let rows: readonly unknown[] | undefined;
	let reads = 0;
	let visits = 0;
	const readMetadata = SoundscaperDesktopProjectLibraryCatalog.prototype.readMetadata;
	const catalog = context.mock.method(SoundscaperDesktopProjectLibraryCatalog.prototype, 'readMetadata', function (
		this: SoundscaperDesktopProjectLibraryCatalog,
	) {
		const metadata = readMetadata.call(this);
		rows = metadata.projects;
		return metadata;
	});
	const readProjectBundle = SoundscaperDesktopProjectLibraryPublicationHost.prototype.readProjectBundle;
	const host = context.mock.method(SoundscaperDesktopProjectLibraryPublicationHost.prototype, 'readProjectBundle', function (
		this: SoundscaperDesktopProjectLibraryPublicationHost, ...args: Parameters<typeof readProjectBundle>
	) {
		rows = undefined;
		reads++;
		return readProjectBundle.call(this, ...args);
	});
	type Predicate = (row: unknown, index: number, array: readonly unknown[]) => unknown;
	type ArraySearch = (this: readonly unknown[], predicate: Predicate, receiver?: unknown) => unknown;
	const searches = (['filter', 'some'] as const).map(method => {
		const original = Object.getOwnPropertyDescriptor(Array.prototype, method);
		assert.ok(original);
		const search: ArraySearch = Array.prototype[method];
		Object.defineProperty(Array.prototype, method, {
			...original,
			value(this: readonly unknown[], predicate: Predicate, receiver?: unknown): unknown {
				if (this !== rows) return search.call(this, predicate, receiver);
				return search.call(this, (row, index, array) => {
					visits++;
					return predicate.call(receiver, row, index, array);
				});
			},
		});
		return { method, original };
	});
	return {
		visits: () => visits,
		bundleReads: () => reads,
		restore() {
			for (const { method, original } of searches) Object.defineProperty(Array.prototype, method, original);
			host.mock.restore();
			catalog.mock.restore();
		},
	};
}

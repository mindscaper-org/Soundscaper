/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash, type Hash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { createTestTempDirectory } from './helpers/soundscaper-test-temp-directory.ts';
import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import type { SoundscaperDesktopLibraryMetadata } from '../desktop/soundscaper-project-library-metadata.ts';
import { validateSoundscaperDesktopProjectLibraryHostBundle } from '../desktop/soundscaper-project-library-transfer-contract.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

test('ordinary native Open and unchanged Save reuse the live catalog project index', async () => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-open-index-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-open-index' },
		onLeaseLost: () => undefined, testControl: null,
	}).catch(async (error: unknown) => {
		await rm(appDataPath, { recursive: true, force: true });
		throw error;
	});
	try {
		const session = main.openSession(handshake);
		const project = createSoundscaperProject({ id: 'native-open-index-project', title: 'The exact saved project' });
		const publicationId = 'c'.repeat(48);
		await session.beginPublication({ publicationId, expectedMetadataRevision: 0, expectedProject: null, project, bodies: [] });
		const saved = await session.finishPublication({ publicationId });
		const { databasePath } = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
		using database = new DatabaseSync(databasePath);
		const filler = Array.from({ length: 4_095 }, (_, index) => {
			const id = index.toString(16).padStart(48, '0');
			return { ...saved.project, id, projectId: `distractor-${String(index)}`,
				metadataFile: `${id}/${String(saved.project.projectRevision)}-${saved.project.sha256}.json` };
		});
		const metadata: SoundscaperDesktopLibraryMetadata = {
			schemaVersion: 1, revision: saved.metadataRevision, media: [], projects: [...filler, saved.project],
		};
		const writeCatalog = database.prepare('UPDATE library_metadata SET json = ?, digest = ? WHERE singleton = 1');
		const catalogText = JSON.stringify(metadata);
		const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
		const catalogDigest = sha256(catalogText);
		writeCatalog.run(catalogText, catalogDigest);
		const writeFence = await session.claimProjectWriteFence(project.id);
		const unchangedSave = { projectId: project.id, writeFence, expectedDocument: project };
		const originals = (['find', 'filter'] as const).map(method => ({
			method, descriptor: Object.getOwnPropertyDescriptor(Array.prototype, method)!,
		}));
		let catalogVisits = 0;
		for (const { method, descriptor } of originals) {
			const search = Array.prototype[method];
			Object.defineProperty(Array.prototype, method, {
				...descriptor,
				value: function (this: readonly unknown[], predicate: (value: unknown, index: number, rows: readonly unknown[]) => unknown, thisArg?: unknown) {
					const head = this[0] as { projectId?: string } | undefined;
					if (this.length !== metadata.projects.length || head?.projectId !== 'distractor-0') {
						return Reflect.apply(search, this, [predicate, thisArg]) as unknown;
					}
					return Reflect.apply(search, this, [(value: unknown, index: number, rows: readonly unknown[]) => {
						catalogVisits++;
						return predicate.call(thisArg, value, index, rows);
					}]) as unknown;
				},
			});
		}
		try {
			for (let open = 0; open < 8; open++) {
				assert.deepEqual(await session.readProjectBundle(project.id), saved);
				assert.equal(await session.checkProjectWriteFence(unchangedSave), true);
			}
		} finally {
			for (const { method, descriptor } of originals) Object.defineProperty(Array.prototype, method, descriptor);
		}
		const renamed = JSON.stringify({ ...metadata, projects: [...filler, { ...saved.project, name: 'Different title in live metadata' }] });
		writeCatalog.run(renamed, catalogDigest);
		await assert.rejects(session.readProjectBundle(project.id), /digest and revision integrity/u);
		await assert.rejects(session.checkProjectWriteFence(unchangedSave), /digest and revision integrity/u);
		writeCatalog.run(renamed, sha256(renamed));
		await assert.rejects(session.readProjectBundle(project.id), /document disagrees with its metadata/u);
		const removed = JSON.stringify({ ...metadata, projects: filler });
		writeCatalog.run(removed, sha256(removed));
		assert.equal(await session.readProjectBundle(project.id), null);
		assert.equal(await session.checkProjectWriteFence(unchangedSave), false);
		writeCatalog.run(catalogText, catalogDigest);
		assert.deepEqual(await session.readProjectBundle(project.id), saved);
		assert.equal(await session.checkProjectWriteFence(unchangedSave), true);
		assert.equal(await session.readProjectBundle('missing-project'), null);

		const raw = { metadata: { ...metadata, projects: [saved.project] }, document: saved.document, bodies: [] };
		assert.deepEqual(validateSoundscaperDesktopProjectLibraryHostBundle(raw, project.id), saved);
		const duplicateId = 'a'.repeat(48);
		const duplicate = { ...saved.project, id: duplicateId,
			metadataFile: `${duplicateId}/${String(saved.project.projectRevision)}-${saved.project.sha256}.json` };
		const ambiguous = { ...raw.metadata, projects: [saved.project, duplicate] };
		assert.throws(() => validateSoundscaperDesktopProjectLibraryHostBundle({ ...raw, metadata: ambiguous }, project.id), /duplicate project identity/u);
		assert.throws(() => validateSoundscaperDesktopProjectLibraryHostBundle(raw, project.id, undefined, () => ambiguous), /no unique requested project/u);
		assert.throws(() => validateSoundscaperDesktopProjectLibraryHostBundle(raw, 'missing-project'), /no unique requested project/u);
		assert.equal(catalogVisits, 0, 'Main Open and unchanged Save must reuse the catalog identity lookup');
	} finally {
		try { await main.close(); } finally { await rm(appDataPath, { recursive: true, force: true }); }
	}
});

test('alternating native Opens reuse bounded document evidence and still verify the actual files', { timeout: 15_000 }, async context => {
	const appDataPath = await createTestTempDirectory(context, 'soundscaper-open-documents-');
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-open-documents' },
		onLeaseLost: () => undefined, testControl: null,
	});
	try {
		const session = main.openSession(handshake);
		const save = async (label: string, comments: string, expectedMetadataRevision: number) => {
			const project = createSoundscaperProject({ id: `native-open-${label}`, title: `Saved document ${label}`, metadata: { comments } });
			const publicationId = expectedMetadataRevision.toString(16).padStart(48, 'a');
			await session.beginPublication({ publicationId, expectedMetadataRevision, expectedProject: null, project, bodies: [] });
			return session.finishPublication({ publicationId });
		};
		const first = await save('first', 'α'.repeat(768 * 1024), 0);
		const second = await save('second', 'β'.repeat(768 * 1024), first.metadataRevision);
		const large = await save('large', 'γ'.repeat(3 * 1024 ** 2), second.metadataRevision);
		const read = async (saved: typeof first) => assert.deepEqual(await session.readProjectBundle(saved.project.projectId), {
			...saved, metadataRevision: large.metadataRevision,
		});
		const decode = context.mock.method(TextDecoder.prototype, 'decode');
		const hashPrototype = Object.getPrototypeOf(createHash('sha256')) as Hash;
		const digest = context.mock.method(hashPrototype, 'digest');
		const decodedBytes = () => decode.mock.calls.reduce((count, { arguments: [bytes] }) =>
			count + (ArrayBuffer.isView(bytes) ? bytes.byteLength : 0), 0);
		try {
			for (let pass = 0; pass < 4; pass++) {
				await read(first);
				await read(second);
			}
			assert.equal(decodedBytes(), first.project.byteLength + second.project.byteLength);
			for (const { project } of [first, second]) {
				assert.equal(digest.mock.calls.filter(({ result }) => result === project.sha256).length, 4);
			}

			await read(large);
			const afterLarge = decodedBytes();
			await read(second);
			assert.equal(decodedBytes(), afterLarge);
			await read(first);
			assert.equal(decodedBytes(), afterLarge + first.project.byteLength, 'the aggregate bound evicts the least recently read document');

			const { libraryRoot } = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
			const path = join(libraryRoot, 'projects', first.project.metadataFile);
			const changed = first.document.replace('Saved document first', 'Other document first');
			assert.notEqual(changed, first.document);
			assert.equal(Buffer.byteLength(changed), Buffer.byteLength(first.document));
			await writeFile(path, changed);
			try { await assert.rejects(session.readProjectBundle(first.project.projectId), /failed SHA-256 snapshot verification/u); }
			finally { await writeFile(path, first.document); }
			await read(first);
		} finally {
			digest.mock.restore();
			decode.mock.restore();
		}
	} finally { await main.close(); }
});

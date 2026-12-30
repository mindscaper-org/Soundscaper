/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import {
	createSoundscaperDesktopLibraryFreezeMediaBinding, SOUNDSCAPER_DESKTOP_LIBRARY_FREEZE_MEDIA_ENCODING as encoding,
	SOUNDSCAPER_DESKTOP_LIBRARY_FREEZE_MEDIA_MIME_TYPE as mimeType,
} from '../desktop/soundscaper-project-library-media-binding.ts';
import { emptySoundscaperDesktopLibraryMetadata } from '../desktop/soundscaper-project-library-metadata.ts';
import { SoundscaperDesktopProjectLibraryTransferService } from '../desktop/soundscaper-project-library-transfer-service.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { allocateTestTempDirectory } from './helpers/test-temp-directory.ts';

test('warm native Open reuses an exact verified plain project while still reading live authority', async context => {
	const appDataPath = await allocateTestTempDirectory('soundscaper-plain-transfer-proof-');
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, onLeaseLost: () => undefined, testControl: null,
		owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-open-proof' },
	}).catch(async (error: unknown) => {
		await rm(appDataPath, { force: true, recursive: true }).catch(() => undefined);
		throw error;
	});
	context.after(async () => {
		try { await main.close(); } finally { await rm(appDataPath, { force: true, recursive: true }); }
	});
	const session = main.openSession(handshake);
	const project = createSoundscaperProject({
		id: 'native-large-project', title: 'Saved programme', metadata: { comments: '音形.wav · '.repeat(24_576) },
	});
	const firstId = 'c'.repeat(48);
	await session.beginPublication({ publicationId: firstId, expectedMetadataRevision: 0, expectedProject: null, project, bodies: [] });
	const saved = await session.finishPublication({ publicationId: firstId });
	const document = saved.document;
	const changed = document.replace('Saved programme', 'Other programme');
	assert.notEqual(changed, document);
	assert.equal(Buffer.byteLength(changed), Buffer.byteLength(document));
	const open = () => session.readProjectBundle(project.id);
	let verifiedDocuments = 0;
	const parse = JSON.parse;
	const diagnostic = context.mock.method(JSON, 'parse', (text: string, reviver?: Parameters<typeof parse>[1]): unknown => {
		if (text === document) verifiedDocuments += 1;
		return parse(text, reviver) as unknown;
	});
	try {
		for (let index = 0; index < 6; index++) assert.deepEqual(await open(), saved);
		context.diagnostic(`Validated document bytes across six native Opens: ${verifiedDocuments * Buffer.byteLength(document)}`);
		assert.equal(verifiedDocuments, 1, 'repeated native Opens can reuse the validated document of this exact view');
		const secondId = 'd'.repeat(48);
		await session.beginPublication({ publicationId: secondId, expectedMetadataRevision: saved.metadataRevision, expectedProject: null,
			project: createSoundscaperProject({ id: 'independent-project', title: 'An unrelated Save' }), bodies: [] });
		const other = await session.finishPublication({ publicationId: secondId });
		const refreshed = { ...saved, metadataRevision: other.metadataRevision };
		assert.deepEqual(await open(), refreshed);
		assert.deepEqual(await open(), refreshed);
		assert.equal(verifiedDocuments, 2, 'the current catalog retains its own exact transfer projection');
	} finally { diagnostic.mock.restore(); }

	const { databasePath, projectsRoot } = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
	using database = new DatabaseSync(databasePath);
	const replaceText = database.prepare('UPDATE project_revisions SET document_json = ? WHERE project_id = ? AND project_revision = ?');
	const physical = join(projectsRoot, saved.project.metadataFile);
	try {
		await writeFile(physical, changed, 'utf8');
		await assert.rejects(open(), /failed SHA-256 snapshot verification/u);
	} finally { await writeFile(physical, document, 'utf8'); }
	try {
		replaceText.run(changed, project.id, project.revision);
		await assert.rejects(open(), /disagrees with its immutable revision/u);
	} finally { replaceText.run(document, project.id, project.revision); }
	assert.equal((await open())?.document, document);
	const body = { kind: 'audio-freeze', encoding, mimeType, sourceId: 'unrelated-freeze', storageKey: 'unrelated-freeze',
		sha256: 'b'.repeat(64), byteLength: 4 };
	const binding = createSoundscaperDesktopLibraryFreezeMediaBinding(body.sourceId, body.storageKey, body.byteLength, body.sha256);
	database.prepare(`INSERT INTO managed_bodies (body_id, kind, encoding, binding_id, source_id, storage_key,
		relative_file, mime_type, byte_length, sha256, descriptor_json, state, published_at_ms)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', 0)`).run(binding.id, body.kind, body.encoding, binding.id, body.sourceId,
		body.storageKey, binding.relativeFile, body.mimeType, body.byteLength, body.sha256, JSON.stringify({ ...body, bindingId: binding.id }));
	try {
		database.prepare('INSERT INTO project_revision_bodies (project_id, project_revision, ordinal, body_id) VALUES (?, ?, 0, ?)')
			.run(project.id, project.revision, binding.id);
		await assert.rejects(open(), /freeze body set.*conflicts with the document/u);
	} finally {
		database.prepare('DELETE FROM project_revision_bodies WHERE body_id = ?').run(binding.id);
		database.prepare('DELETE FROM managed_bodies WHERE body_id = ?').run(binding.id);
	}
	assert.equal((await open())?.document, document);

	const metadata = { ...emptySoundscaperDesktopLibraryMetadata(), revision: saved.metadataRevision, projects: [saved.project] };
	let rawDocument = document;
	const raw = SoundscaperDesktopProjectLibraryTransferService.create({ host: {
		readProjectBundle: () => Promise.resolve({ metadata, document: rawDocument, bodies: [] }),
		readBodyChunk: () => assert.fail('a plain project has no PCM body'),
	} }).openSession(handshake);
	assert.deepEqual(await raw.readProjectBundle(project.id), saved);
	rawDocument = changed;
	await assert.rejects(raw.readProjectBundle(project.id), /byte length or digest changed/u);
});

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { fixtureSha256 } from './helpers/fixture-sha256.ts';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { createSoundscaperDesktopProjectLibraryHandshake } from '../desktop/soundscaper-project-library-contract.ts';
import { initializeSoundscaperDesktopProjectLibraryDatabase } from '../desktop/soundscaper-project-library-database.ts';
import {
	createSoundscaperDesktopLibraryFreezeMediaBinding,
	SOUNDSCAPER_DESKTOP_LIBRARY_FREEZE_MEDIA_ENCODING,
	SOUNDSCAPER_DESKTOP_LIBRARY_FREEZE_MEDIA_MIME_TYPE,
} from '../desktop/soundscaper-project-library-media-binding.ts';
import { SoundscaperDesktopProjectLibraryPublicationHost } from '../desktop/soundscaper-project-library-publication-host.ts';
import { createFixtureBytes } from './helpers/generated-fixture-arrays.ts';
import { allocateTestTempDirectory } from './helpers/test-temp-directory.ts';
import { ensureTestFileParent } from './helpers/test-file-parent.ts';

test('a range session parses the persisted descriptor once and notices a changed row', async (context) => {
	const { host, database, body, bytes, descriptor } = await managedBody(context);
	const parse = JSON.parse;
	let parsed = 0;
	context.mock.method(JSON, 'parse', (text: string) => {
		if (text === descriptor) parsed++;
		return parse(text) as unknown;
	});

	for (let offset = 0; offset < bytes.length; offset += 4) {
		assert.deepEqual(await host.readBodyChunk(body, { offset, length: 4 }), bytes.slice(offset, offset + 4));
	}
	assert.equal(parsed, 1);
	database.prepare('UPDATE managed_bodies SET descriptor_json = ? WHERE body_id = ?')
		.run(JSON.stringify({ ...body, storageKey: 'changed-store' }), body.bindingId);
	await assert.rejects(host.readBodyChunk(body, { offset: 0, length: 4 }), /body identity changed/u);
});

test('body ranges reuse the lookup statement and observe a deleted row', async (context) => {
	const { host, database, body, bytes } = await managedBody(context);
	const prepare = database.prepare.bind(database);
	let prepared = 0;
	context.mock.method(database, 'prepare', (query: string) => {
		if (query.includes('FROM managed_bodies WHERE body_id = ?')) prepared++;
		return prepare(query);
	});

	assert.deepEqual(await host.readBodyChunk(body, { offset: 0, length: 4 }), bytes.slice(0, 4));
	assert.deepEqual(await host.readBodyChunk(body, { offset: 4, length: 4 }), bytes.slice(4, 8));
	assert.equal(prepared, 1);
	database.prepare('DELETE FROM managed_bodies WHERE body_id = ?').run(body.bindingId);
	await assert.rejects(host.readBodyChunk(body, { offset: 4, length: 4 }), /managed body is unavailable/u);
});

test('a managed body read refuses a different stored path with the same bytes', async (context) => {
	const { host, database, body, bytes } = await managedBody(context);
	assert.deepEqual(await host.readBodyChunk(body, { offset: 0, length: 4 }), bytes.slice(0, 4));
	const other = createSoundscaperDesktopLibraryFreezeMediaBinding(
		'second-source', body.storageKey, body.byteLength, body.sha256,
	);
	const otherFile = join(host.paths.managedMediaRoot, other.relativeFile);
	await ensureTestFileParent(otherFile);
	await writeFile(otherFile, bytes);
	database.prepare('UPDATE managed_bodies SET relative_file = ? WHERE body_id = ?')
		.run(other.relativeFile, body.bindingId);
	await assert.rejects(host.readBodyChunk(body, { offset: 0, length: 4 }), /body identity changed/u);
});

async function managedBody(context: test.TestContext) {
	const root = await allocateTestTempDirectory('soundscaper-managed-body-');
	const database = new DatabaseSync(':memory:');
	context.after(async () => {
		database.close();
		await rm(root, { recursive: true, force: true });
	});
	initializeSoundscaperDesktopProjectLibraryDatabase(database);
	const host = SoundscaperDesktopProjectLibraryPublicationHost.create({ database, appDataPath: root });
	host.acceptHandshake(createSoundscaperDesktopProjectLibraryHandshake());
	const bytes = createFixtureBytes(64, (index) => index);
	const sha256 = fixtureSha256(bytes);
	const binding = createSoundscaperDesktopLibraryFreezeMediaBinding('freeze-source', 'freeze-store', bytes.length, sha256);
	const body = {
		kind: binding.category, encoding: SOUNDSCAPER_DESKTOP_LIBRARY_FREEZE_MEDIA_ENCODING, bindingId: binding.id,
		sourceId: 'freeze-source', storageKey: 'freeze-store', mimeType: SOUNDSCAPER_DESKTOP_LIBRARY_FREEZE_MEDIA_MIME_TYPE,
		byteLength: bytes.length, sha256,
	};
	const descriptor = JSON.stringify(body);
	const path = join(host.paths.managedMediaRoot, binding.relativeFile);
	await ensureTestFileParent(path);
	await writeFile(path, bytes);
	database.prepare(`INSERT INTO managed_bodies (
		body_id, kind, encoding, binding_id, source_id, storage_key, relative_file, mime_type,
		byte_length, sha256, descriptor_json, state, published_at_ms
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', 0)`)
		.run(body.bindingId, body.kind, body.encoding, body.bindingId, body.sourceId, body.storageKey,
			binding.relativeFile, body.mimeType, body.byteLength, body.sha256, descriptor);
	return { body, bytes, database, descriptor, host };
}

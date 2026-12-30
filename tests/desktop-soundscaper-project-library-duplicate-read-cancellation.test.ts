/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { SoundscaperDesktopProjectLibraryPublicationHost } from '../desktop/soundscaper-project-library-publication-host.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { deferred } from './helpers/async-test-control.ts';
import { allocateTestTempDirectory } from './helpers/test-temp-directory.ts';

test('closing a native Duplicate session while its verified source reply is pending skips the source parses', { timeout: 10_000 }, async context => {
	const appDataPath = await allocateTestTempDirectory('soundscaper-duplicate-read-cancellation-');
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, onLeaseLost: () => undefined, testControl: null,
		owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-duplicate-read-cancellation' },
	}).catch(async (error: unknown) => {
		await rm(appDataPath, { recursive: true, force: true }).catch(() => undefined);
		throw error;
	});
	context.after(async () => {
		try { await main.close(); } finally { await rm(appDataPath, { recursive: true, force: true }); }
	});
	const session = main.openSession(handshake);
	const original = createSoundscaperProject({
		id: 'source-for-native-duplicate', title: 'Source for Duplicate', metadata: { comments: '音形.wav · '.repeat(65_536) },
	});
	const publicationId = 'c'.repeat(48);
	await session.beginPublication({ publicationId, expectedMetadataRevision: 0, expectedProject: null, project: original, bodies: [] });
	const saved = await session.finishPublication({ publicationId });
	const request = {
		sourceProjectId: original.id, copyProjectId: 'cancelled-native-duplicate', title: 'Copied programme', timestamp: original.updatedAt,
		duplicateOperationId: 'd'.repeat(48), expectedMetadataRevision: saved.metadataRevision,
		expectedSource: { projectRevision: saved.project.projectRevision, projectSha256: saved.project.sha256 },
	};

	const verified = deferred<void>();
	const deliver = deferred<void>();
	const readBundle = SoundscaperDesktopProjectLibraryPublicationHost.prototype.readProjectBundle;
	const hold = context.mock.method(SoundscaperDesktopProjectLibraryPublicationHost.prototype, 'readProjectBundle', async function (
		this: SoundscaperDesktopProjectLibraryPublicationHost, projectId: string, signal?: AbortSignal,
	) {
		const result = await readBundle.call(this, projectId, signal);
		if (projectId === original.id) {
			assert.ok(result);
			verified.resolve();
			await deliver.promise;
		}
		return result;
	});
	const parse = JSON.parse;
	let decoded = 0;
	const observe = context.mock.method(JSON, 'parse', (text: string, reviver?: Parameters<typeof parse>[1]): unknown => {
		if (text === saved.document) decoded += Buffer.byteLength(text);
		return parse(text, reviver) as unknown;
	});
	const copying = session.duplicateProject(request);
	const refused = assert.rejects(copying, /main session is closed/u);
	try {
		await Promise.race([verified.promise, copying.then(() => assert.fail('the native copy completed without waiting for its source'))]);
		const close = session.close();
		deliver.resolve();
		await Promise.all([close, refused]);
	} finally {
		deliver.resolve();
		await refused;
		hold.mock.restore();
		observe.mock.restore();
	}
	const { databasePath, libraryRoot } = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
	using database = new DatabaseSync(databasePath);
	assert.equal(database.prepare('SELECT COUNT(*) AS count FROM publication_journal WHERE project_id = ?').get(request.copyProjectId)?.count, 0);
	assert.deepEqual(await readdir(join(libraryRoot, 'stage')), []);
	const successor = main.openSession(handshake);
	assert.equal(await successor.readProjectBundle(request.copyProjectId), null);
	assert.deepEqual(await successor.readProjectBundle(original.id), saved);
	const copied = await successor.duplicateProject(request);
	assert.equal(copied.project.projectId, request.copyProjectId);
	assert.equal(copied.project.name, request.title);
	assert.deepEqual(await successor.readProjectBundle(request.copyProjectId), copied);
	const copy = JSON.parse(copied.document) as typeof original;
	assert.equal(copy.metadata.comments, original.metadata.comments);
	assert.equal(decoded, 0, 'retiring the native session should skip parsing the completed source reply');
});

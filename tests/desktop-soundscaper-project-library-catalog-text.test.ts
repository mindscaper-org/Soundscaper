/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import {
	createSoundscaperDesktopProjectLibraryHandshake,
	createSoundscaperDesktopProjectLibraryPaths,
} from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import type { SoundscaperDesktopLibraryProject } from '../desktop/soundscaper-project-library-metadata.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

test('native List counts bounded UTF-8 project text without allocating bytes for ordinary fields', async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-catalog-text-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	try {
		const main = await SoundscaperDesktopProjectLibraryMain.start({
			appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-catalog-text' },
			onLeaseLost: () => undefined, testControl: null,
		});
		try {
			using database = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(appDataPath).databasePath);
			const update = database.prepare('UPDATE library_metadata SET revision = 1, json = ?, digest = ? WHERE singleton = 1');
			const writeCatalog = (projects: readonly SoundscaperDesktopLibraryProject[], digest?: string): void => {
				const json = JSON.stringify({ schemaVersion: 1, revision: 1, projects, media: [] });
				update.run(json, digest ?? createHash('sha256').update(json).digest('hex'));
			};
			const session = main.openSession(handshake);
			const projects = createFixtureArray(4_096, (index) => catalogProject(index));
			writeCatalog(projects);
			const fields = new Set(projects.flatMap(({ projectId, name }) => [projectId, name]));
			const original = TextEncoder.prototype.encode;
			let encodedFields = 0;
			const observed = context.mock.method(TextEncoder.prototype, 'encode', function (
				this: TextEncoder, ...args: Parameters<typeof original>
			) {
				if (args[0] !== undefined && fields.has(args[0])) encodedFields++;
				return original.call(this, ...args);
			});
			const list = await session.listProjects().finally(() => observed.mock.restore());
			assert.equal(list.metadataRevision, 1);
			assert.deepEqual(list.projects.map(({ id, title }) => [id, title]),
				[...projects].reverse().map(({ projectId, name }) => [projectId, name]));
			assert.equal(encodedFields, 0, 'a cold List can prove ordinary text lengths without materializing UTF-8');

			for (const [projectId, name] of [
				[`${'音'.repeat(1_365)}i`, `${'界'.repeat(341)}t`],
				['🎙'.repeat(1_024), '🎵'.repeat(256)],
				[`${'\uD800'.repeat(1_365)}i`, `${'\uDFFF'.repeat(341)}t`],
			] as const) {
				const boundary = { ...catalogProject(0), projectId, name };
				assert.equal(Buffer.byteLength(projectId, 'utf8'), 4_096);
				assert.equal(Buffer.byteLength(name, 'utf8'), 1_024);
				writeCatalog([boundary]);
				const accepted = await session.listProjects();
				assert.equal(accepted.projects[0]?.id, projectId);
				assert.equal(accepted.projects[0]?.title, name);
				writeCatalog([{ ...boundary, projectId: `${projectId}x` }]);
				await assert.rejects(session.listProjects(), /project identity is invalid/u);
				writeCatalog([{ ...boundary, name: `${name}x` }]);
				await assert.rejects(session.listProjects(), /project name is invalid/u);
				writeCatalog([boundary], '0'.repeat(64));
				await assert.rejects(session.listProjects(), /failed digest and revision integrity/u);
				writeCatalog([boundary]);
				assert.deepEqual(await session.listProjects(), accepted);
			}
		} finally { await main.close(); }
	} finally { await rm(appDataPath, { recursive: true, force: true }); }
});

function catalogProject(index: number): SoundscaperDesktopLibraryProject {
	const id = `recording-session-${index}`;
	const sha256 = 'a'.repeat(64);
	return {
		id, projectId: `soundscaper-recording-${index}`, name: `録音 ${index}: atmosphere and field recording`,
		metadataFile: `${id}/0-${sha256}.json`, preferredProduct: 'soundscaper', updatedAtMs: index,
		schemaFamily: 'soundscaper', schemaVersion: 1, projectRevision: 0, byteLength: 2, sha256,
	};
}

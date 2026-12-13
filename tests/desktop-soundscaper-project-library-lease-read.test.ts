/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import test from 'node:test';

import { SoundscaperDesktopProjectLibraryCatalog } from '../desktop/soundscaper-project-library-catalog.ts';
import { createSoundscaperDesktopProjectLibraryHandshake } from '../desktop/soundscaper-project-library-contract.ts';
import { initializeSoundscaperDesktopProjectLibraryDatabase } from '../desktop/soundscaper-project-library-database.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { assertSoundscaperDesktopProjectLibraryPublicationLease } from '../desktop/soundscaper-project-library-publication-persistence.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

const handshake = createSoundscaperDesktopProjectLibraryHandshake();
const owner = { product: 'soundscaper' as const, processId: process.pid, instanceId: 'native-lease-observer' };

test('ordinary native saves reuse the writer lease query while reading the current row', async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-native-lease-reads-'));
	context.after(() => rm(appDataPath, { recursive: true, force: true }));
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, owner, onLeaseLost: () => undefined,
		testControl: { leaseTtlMs: 30_000, renewIntervalMs: 10_000, checkpoint: null },
	});
	try {
		const session = main.openSession(handshake);
		const initial = createSoundscaperProject({ id: 'real-native-lease-project', title: 'The exact saved project' });
		const publicationId = 'c'.repeat(48);
		await session.beginPublication({ publicationId, expectedMetadataRevision: 0, expectedProject: null, project: initial, bodies: [] });
		let saved = await session.finishPublication({ publicationId });
		using probe = new DatabaseSync(':memory:');
		const statements = Object.getPrototypeOf(probe.prepare('SELECT 1')) as StatementSync;
		const prepare = DatabaseSync.prototype.prepare;
		const get = statements.get;
		const isLeaseQuery = (source: string) => /SELECT active, lease_id AS leaseId, fencing_token AS fencingToken/u.test(source)
			&& /FROM library_lease WHERE singleton = 1/u.test(source);
		let preparations = 0;
		let readings = 0;
		const preparation = context.mock.method(DatabaseSync.prototype, 'prepare', function (
			this: DatabaseSync, source: string,
		) {
			if (isLeaseQuery(source)) preparations++;
			return prepare.call(this, source);
		});
		const reading = context.mock.method(statements, 'get', function (
			this: StatementSync, ...args: Parameters<typeof get>
		) {
			if (isLeaseQuery(this.sourceSQL)) readings++;
			return get.call(this, ...args);
		});
		try {
			let project = initial;
			for (let index = 1; index <= 6; index++) {
				const editId = index.toString(16).padStart(48, 'd');
				project = applySoundscaperProjectCommand(project, { type: 'project/rename', title: `Saved title ${String(index)}` });
				await session.beginPublication({ publicationId: editId, expectedMetadataRevision: saved.metadataRevision,
					expectedProject: { projectRevision: saved.project.projectRevision, projectSha256: saved.project.sha256 },
					project, bodies: [] });
				saved = await session.finishPublication({ publicationId: editId });
				assert.equal(saved.document, JSON.stringify(project));
			}
			assert.deepEqual(await session.readProjectBundle(initial.id), saved);
			assert.ok(readings >= 6 * 4, 'each save rechecks ownership at its publication phases');
			assert.equal(preparations, 0, `the same live statement serves ${String(readings)} warm lease checks`);
		} finally {
			reading.mock.restore();
			preparation.mock.restore();
		}
	} finally { await main.close(); }
});

test('a reopened SQLite owner checks its own current project writer lease', () => {
	const database = new DatabaseSync(':memory:');
	try {
		const acquire = (instanceId: string, id: string) => {
			initializeSoundscaperDesktopProjectLibraryDatabase(database);
			const catalog = SoundscaperDesktopProjectLibraryCatalog.create({ database,
				owner: { ...owner, instanceId }, now: () => 0, randomId: () => id });
			catalog.acceptHandshake(handshake);
			return catalog.acquireLease({ ttlMs: 1_000 });
		};
		const first = acquire('first-live-owner', 'a'.repeat(48));
		assert.deepEqual(assertSoundscaperDesktopProjectLibraryPublicationLease(database, first, 0), first);
		database.close();
		database.open();
		const next = acquire('next-live-owner', 'b'.repeat(48));
		assert.throws(() => assertSoundscaperDesktopProjectLibraryPublicationLease(database, first, 0), /writer lease/u);
		assert.deepEqual(assertSoundscaperDesktopProjectLibraryPublicationLease(database, next, 0), next);
		assert.throws(() => assertSoundscaperDesktopProjectLibraryPublicationLease(database, next, next.expiresAtMs), /writer lease/u);
		database.exec("UPDATE library_lease SET owner_instance_id = 'changed-owner'");
		assert.throws(() => assertSoundscaperDesktopProjectLibraryPublicationLease(database, next, 0), /writer lease/u);
		database.exec("UPDATE library_lease SET owner_instance_id = 'next-live-owner'");
		assert.deepEqual(assertSoundscaperDesktopProjectLibraryPublicationLease(database, next, 0), next);
	} finally { if (database.isOpen) database.close(); }
});

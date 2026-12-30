/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { validateSoundscaperDesktopProjectLibraryJournalRow } from '../desktop/soundscaper-project-library-persistence-codecs.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { allocateTestTempDirectory } from './helpers/test-temp-directory.ts';

for (const [scenario, timing] of [
	['settled', 'normal completion after rollback'],
	['prepared', 'recovery of a prepared deletion after rollback'],
	['committed', 'recovery of a committed deletion after rollback'],
	['forward', 'completion when the clock advances'],
] as const) {
	test(`native Delete retains valid journal times during ${timing}`, async context => {
		const appDataPath = await allocateTestTempDirectory('soundscaper-delete-clock-');
		const handshake = createSoundscaperDesktopProjectLibraryHandshake();
		const instances: SoundscaperDesktopProjectLibraryMain[] = [];
		let now = Date.now();
		context.mock.method(Date, 'now', () => now);
		context.after(async () => {
			try { for (const main of instances.reverse()) await main.close(); }
			finally { await rm(appDataPath, { recursive: true, force: true }); }
		});
		const interruption = new Error('Deletion interrupted after its durable checkpoint.');
		let deleting = false;
		async function start(instanceId: string) {
			const main = await SoundscaperDesktopProjectLibraryMain.start({
				appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId },
				onLeaseLost: () => undefined, testControl: { leaseTtlMs: 30_000, renewIntervalMs: 10_000, checkpoint(point: string) {
					if (!deleting) return;
					if (point === 'prepared') now += scenario === 'forward' ? 7 : -5_000;
					if (point === scenario) throw interruption;
				} },
			});
			instances.push(main);
			return main;
		}
		const initial = await start('delete-clock');
		const session = initial.openSession(handshake);
		const project = createSoundscaperProject({ id: 'clock-deleted-project', title: 'The exact saved project' });
		const publicationId = 'c'.repeat(48);
		await session.beginPublication({ publicationId, expectedMetadataRevision: 0, expectedProject: null, project, bodies: [] });
		const saved = await session.finishPublication({ publicationId });
		const createdAtMs = now;
		deleting = true;
		const remove = session.deleteProject({ projectId: project.id, expectedMetadataRevision: saved.metadataRevision,
			expectedProject: { projectRevision: saved.project.projectRevision, projectSha256: saved.project.sha256 } });
		const expectedRevision = saved.metadataRevision + 1;
		using database = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(appDataPath).databasePath);
		const journalByRevision = database.prepare('SELECT * FROM metadata_journal WHERE next_revision = ?');
		if (scenario === 'prepared' || scenario === 'committed') {
			await assert.rejects(remove, error => error === interruption);
			const pending = journalByRevision.get(expectedRevision);
			assert.ok(pending);
			assert.equal(pending.completed_at_ms, null);
			assert.equal(validateSoundscaperDesktopProjectLibraryJournalRow(pending).state, scenario);
		} else assert.deepEqual(await remove, { projectId: project.id, metadataRevision: expectedRevision, deleted: true });
		deleting = false;
		await initial.close();
		const journal = journalByRevision.get(expectedRevision);
		assert.ok(journal);
		assert.equal(validateSoundscaperDesktopProjectLibraryJournalRow(journal).state, scenario === 'prepared' ? 'recovered' : 'complete');
		assert.equal(journal.created_at_ms, createdAtMs);
		assert.equal(journal.completed_at_ms, scenario === 'forward' ? createdAtMs + 7 : createdAtMs);
		const reopened = await start('delete-clock-reopen');
		assert.deepEqual(await reopened.openSession(handshake).readProjectBundle(project.id), scenario === 'prepared' ? saved : null);
	});
}

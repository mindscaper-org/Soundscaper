/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { chmodSync } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { SoundscaperDesktopProjectLibraryCatalog } from '../desktop/soundscaper-project-library-catalog.ts';
import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { initializeSoundscaperDesktopProjectLibraryDatabase } from '../desktop/soundscaper-project-library-database.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { SoundscaperDesktopProjectLibraryPublicationHost } from '../desktop/soundscaper-project-library-publication-host.ts';
import type {
	SoundscaperDesktopProjectLibraryPublicationCheckpoint,
} from '../desktop/soundscaper-project-library-publication-contract.ts';
import type { SoundscaperDesktopProjectLibraryLease } from '../desktop/soundscaper-project-library-persistence-codecs.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';

test('a live successor settles the same writer’s committed publication without replay', async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-live-settlement-'));
	context.after(() => rm(appDataPath, { recursive: true, force: true }));
	const paths = createSoundscaperDesktopProjectLibraryPaths(appDataPath), stageRoot = join(paths.libraryRoot, 'stage');
	const canDenyUnlink = process.platform !== 'win32' && process.getuid?.() !== 0;
	const interrupted = new Error('Stopped before committed stage retirement');
	let interrupt = true;
	const options = mainOptions(appDataPath, phase => {
		if (phase !== 'committed' || !interrupt) return;
		interrupt = false;
		if (!canDenyUnlink) throw interrupted;
		chmodSync(stageRoot, 0o500);
	});
	const main = await SoundscaperDesktopProjectLibraryMain.start(options);
	const project = createSoundscaperProject({ id: 'live-settlement', title: 'First save' });
	try {
		const session = main.openSession(options.handshake);
		const publicationId = '1'.repeat(48);
		const admission = await session.beginPublication({ publicationId, expectedMetadataRevision: 0, expectedProject: null, project, bodies: [] });
		if (canDenyUnlink) await assert.rejects(session.finishPublication({ publicationId }), { code: 'EACCES', syscall: 'unlink' });
		else await assert.rejects(session.finishPublication({ publicationId }), error => error === interrupted);
		const first = await session.readProjectBundle(project.id);
		assert.ok(first);
		assert.equal(first.project.id, admission.projectEntryId);
		assert.equal(first.project.name, 'First save');
		assert.equal(first.metadataRevision, 1);
		const firstPath = join(paths.projectsRoot, first.project.metadataFile), firstBytes = await readFile(firstPath);
		const stages = await readdir(stageRoot);
		assert.equal(stages.length, 1);
		assert.deepEqual(await readFile(join(stageRoot, stages[0]!)), firstBytes);

		const next = { publicationId: '2'.repeat(48), expectedMetadataRevision: 1,
			expectedProject: { projectRevision: first.project.projectRevision, projectSha256: first.project.sha256 },
			project: applySoundscaperProjectCommand(project, { type: 'project/rename', title: 'Second save' }), bodies: [] };
		if (canDenyUnlink) {
			await assert.rejects(session.beginPublication(next), { code: 'EACCES', syscall: 'unlink' });
			assert.deepEqual(await session.readProjectBundle(project.id), first);
			assert.deepEqual(await readdir(stageRoot), stages);
			chmodSync(stageRoot, 0o700);
		}
		const starting = session.beginPublication(next);
		const competing = session.beginPublication({ ...next, publicationId: '3'.repeat(48) });
		await assert.rejects(competing, /publication capacity is exhausted/u);
		const secondAdmission = await starting;
		const second = await session.finishPublication({ publicationId: next.publicationId });
		assert.equal(second.project.id, secondAdmission.projectEntryId);
		assert.equal(second.project.name, 'Second save');
		assert.equal(second.metadataRevision, 2);
		assert.deepEqual(await session.readProjectBundle(project.id), second);
		await assert.rejects(session.finishPublication({ publicationId }), /publication does not belong to this main session/u);
		await assert.rejects(session.finishPublication({ publicationId: next.publicationId }), /publication does not belong to this main session/u);
		assert.deepEqual(await readFile(firstPath), firstBytes);
		assert.deepEqual(await readdir(stageRoot), []);
		using database = new DatabaseSync(paths.databasePath, { readOnly: true });
		assert.deepEqual(database.prepare('SELECT state FROM publication_journal ORDER BY expected_metadata_revision').all()
			.map(row => row.state), ['complete', 'complete']);
	} finally {
		if (canDenyUnlink && !interrupt) chmodSync(stageRoot, 0o700);
		await main.close();
	}
});

test('a live successor does not complete an uncommitted publication', async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-uncommitted-settlement-'));
	context.after(() => rm(appDataPath, { recursive: true, force: true }));
	const interrupted = new Error('Stopped after preparing the journal');
	let interrupt = true;
	const options = mainOptions(appDataPath, phase => {
		if (phase !== 'prepared' || !interrupt) return;
		interrupt = false;
		throw interrupted;
	});
	const main = await SoundscaperDesktopProjectLibraryMain.start(options);
	try {
		const session = main.openSession(options.handshake);
		const project = createSoundscaperProject({ id: 'uncommitted-settlement', title: 'Prepared save' });
		const request = { publicationId: 'a'.repeat(48), expectedMetadataRevision: 0, expectedProject: null, project, bodies: [] };
		await session.beginPublication(request);
		await assert.rejects(session.finishPublication({ publicationId: request.publicationId }), error => error === interrupted);
		await assert.rejects(session.beginPublication({ ...request, publicationId: 'b'.repeat(48) }), /publication recovery is required/u);
		assert.equal(await session.readProjectBundle(project.id), null);
		using database = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(appDataPath).databasePath, { readOnly: true });
		assert.equal(database.prepare('SELECT state FROM publication_journal').get()?.state, 'prepared');
	} finally { await main.close(); }
});

test('a live successor cannot settle a committed publication from another lease', async context => {
	const fixture = await clockedPublication(context);
	const interrupted = new Error('Stopped after committing the journal');
	fixture.atCheckpoint(phase => { if (phase === 'committed') throw interrupted; });
	await assert.rejects(fixture.host.publish(fixture.request), error => error === interrupted);
	fixture.atCheckpoint(() => undefined);
	const next = { ...fixture.request, expectedMetadataRevision: 1,
		project: createSoundscaperProject({ id: 'foreign-successor', title: 'Successor project' }) };
	const stageRoot = join(fixture.host.paths.libraryRoot, 'stage');
	const firstStages = await readdir(stageRoot);
	assert.equal(firstStages.length, 1);

	fixture.expire();
	await assert.rejects(fixture.host.publish(next), /writer lease/u);
	const takeover = catalog(fixture.database, 'foreign-writer', '2'.repeat(48), () => fixture.request.lease.expiresAtMs);
	takeover.acceptHandshake(createSoundscaperDesktopProjectLibraryHandshake());
	const lease = takeover.acquireLease({ ttlMs: 1_000 });
	await assert.rejects(fixture.host.publish({ ...next, lease }), /publication recovery is required/u);
	assert.deepEqual(await readdir(stageRoot), firstStages);
	assert.equal(fixture.database.prepare('SELECT state FROM publication_journal').get()?.state, 'committed');

	assert.equal((await fixture.host.recover({ lease })).projectId, fixture.request.project.id);
	assert.equal((await fixture.host.publish({ ...next, lease })).metadataRevision, 2);
});

test('a live Save settles an owned committed Delete after metadata storage becomes writable', async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-live-metadata-settlement-'));
	context.after(() => rm(appDataPath, { recursive: true, force: true }));
	let competingWriter: DatabaseSync | undefined, lockOnce = false;
	const options = mainOptions(appDataPath, phase => {
		if (phase !== 'committed' || !lockOnce) return;
		lockOnce = false;
		competingWriter?.exec('BEGIN IMMEDIATE');
	});
	const main = await SoundscaperDesktopProjectLibraryMain.start(options);
	const paths = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
	const removed = createSoundscaperProject({ id: 'to-delete', title: 'Closed project' });
	const survivor = createSoundscaperProject({ id: 'to-retain', title: 'Remaining project' });
	try {
		competingWriter = new DatabaseSync(paths.databasePath);
		const session = main.openSession(options.handshake);
		const firstId = '1'.repeat(48), secondId = '2'.repeat(48);
		await session.beginPublication({ publicationId: firstId, project: removed, expectedMetadataRevision: 0, expectedProject: null, bodies: [] });
		const first = await session.finishPublication({ publicationId: firstId });
		await session.beginPublication({ publicationId: secondId, project: survivor, expectedMetadataRevision: 1, expectedProject: null, bodies: [] });
		const second = await session.finishPublication({ publicationId: secondId });
		lockOnce = true;
		await assert.rejects(session.deleteProject({ projectId: removed.id, expectedMetadataRevision: 2,
			expectedProject: { projectRevision: first.project.projectRevision, projectSha256: first.project.sha256 } }), /database is locked/u);
		const deletion = await session.listProjects();
		assert.equal(deletion.metadataRevision, 3);
		assert.deepEqual(deletion.projects.map(project => project.id), [survivor.id]);
		assert.equal(await session.readProjectBundle(removed.id), null);
		assert.deepEqual(await session.readProjectBundle(survivor.id), { ...second, metadataRevision: 3 });
		assert.equal(competingWriter.prepare('SELECT state FROM metadata_journal').get()?.state, 'committed');

		const next = { publicationId: '3'.repeat(48), expectedMetadataRevision: 3,
			expectedProject: { projectRevision: second.project.projectRevision, projectSha256: second.project.sha256 },
			project: applySoundscaperProjectCommand(survivor, { type: 'project/rename', title: 'Save after deletion' }), bodies: [] };
		await assert.rejects(session.beginPublication(next), /database is locked/u);
		assert.equal(competingWriter.prepare('SELECT state FROM metadata_journal').get()?.state, 'committed');
		competingWriter.exec('ROLLBACK');
		const staleFence = await session.claimProjectWriteFence(survivor.id);
		const writeFence = await session.claimProjectWriteFence(survivor.id);
		await assert.rejects(session.beginPublication({ ...next, writeFence: staleFence, expectedDocument: survivor }), /lost its expected document or writer/u);
		assert.equal(competingWriter.prepare('SELECT state FROM metadata_journal').get()?.state, 'committed');
		const starting = session.beginPublication({ ...next, writeFence, expectedDocument: survivor });
		await assert.rejects(session.beginPublication({ ...next, publicationId: '4'.repeat(48) }), /publication capacity is exhausted/u);
		const admitted = await starting;
		const accepted = await session.finishPublication({ publicationId: next.publicationId });
		assert.equal(accepted.metadataRevision, 4);
		assert.equal(accepted.project.id, admitted.projectEntryId);
		assert.equal(accepted.project.name, 'Save after deletion');
		assert.deepEqual(await session.readProjectBundle(survivor.id), accepted);
		assert.equal(await session.readProjectBundle(removed.id), null);
		assert.equal(competingWriter.prepare('SELECT state FROM metadata_journal').get()?.state, 'complete');
	} finally {
		if (competingWriter?.isTransaction) competingWriter.exec('ROLLBACK');
		competingWriter?.close();
		await main.close();
	}
});

test('a live Save does not settle a prepared metadata deletion', async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-prepared-metadata-settlement-'));
	context.after(() => rm(appDataPath, { recursive: true, force: true }));
	const stopped = new Error('Stopped before metadata commit');
	let interruptOnce = false;
	const options = mainOptions(appDataPath, phase => {
		if (phase !== 'prepared' || !interruptOnce) return;
		interruptOnce = false;
		throw stopped;
	});
	const main = await SoundscaperDesktopProjectLibraryMain.start(options);
	try {
		const session = main.openSession(options.handshake);
		const project = createSoundscaperProject({ id: 'prepared-delete', title: 'Still available' });
		const publicationId = '1'.repeat(48);
		await session.beginPublication({ publicationId, project, expectedMetadataRevision: 0, expectedProject: null, bodies: [] });
		const saved = await session.finishPublication({ publicationId });
		const expectedProject = { projectRevision: saved.project.projectRevision, projectSha256: saved.project.sha256 };
		interruptOnce = true;
		await assert.rejects(session.deleteProject({ projectId: project.id, expectedMetadataRevision: 1, expectedProject }), error => error === stopped);
		const next = applySoundscaperProjectCommand(project, { type: 'project/rename', title: 'Still not deleted' });
		await assert.rejects(session.beginPublication({ publicationId: '2'.repeat(48), project: next,
			expectedMetadataRevision: 1, expectedProject, bodies: [] }), /metadata recovery is required before body publication/u);
		assert.deepEqual(await session.readProjectBundle(project.id), saved);
		using database = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(appDataPath).databasePath, { readOnly: true });
		assert.equal(database.prepare('SELECT state FROM metadata_journal').get()?.state, 'prepared');
	} finally { await main.close(); }
});

test('a live Save cannot settle committed metadata from a different or expired library lease', () => {
	using database = new DatabaseSync(':memory:');
	initializeSoundscaperDesktopProjectLibraryDatabase(database);
	const handshake = createSoundscaperDesktopProjectLibraryHandshake(), stopped = new Error('Stopped after metadata commit');
	let now = 0;
	const first = SoundscaperDesktopProjectLibraryCatalog.create({ database,
		owner: { product: 'soundscaper', processId: 1, instanceId: 'original-metadata-owner' },
		now: () => now, checkpoint(phase: string) { if (phase === 'committed') throw stopped; } });
	first.acceptHandshake(handshake);
	const lease = first.acquireLease({ ttlMs: 1_000 });
	assert.throws(() => first.publishMetadata({ expectedRevision: 0, lease,
		metadata: { schemaVersion: 1, revision: 1, projects: [], media: [] } }), error => error === stopped);
	assert.equal(first.settleCommittedMetadataForPublication(lease, 0), false);
	assert.equal(database.prepare('SELECT state FROM metadata_journal').get()?.state, 'committed');
	now = lease.expiresAtMs;
	assert.throws(() => first.settleCommittedMetadataForPublication(lease, 1), /lease holder no longer owns the lease/u);
	const foreign = catalog(database, 'different-metadata-owner', 'f'.repeat(48), () => now);
	foreign.acceptHandshake(handshake);
	const takeover = foreign.acquireLease({ ttlMs: 1_000 });
	assert.equal(foreign.settleCommittedMetadataForPublication(takeover, 1), false);
	assert.equal(database.prepare('SELECT state FROM metadata_journal').get()?.state, 'committed');
	assert.equal(foreign.recoverMetadata({ lease: takeover }).outcome, 'committed');
});

test('lease loss preserves an aborted publication journal and stages for takeover recovery', async (context) => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-publication-lease-loss-'));
	const database = new DatabaseSync(':memory:');
	context.after(async () => {
		database.close();
		await rm(appDataPath, { recursive: true, force: true });
	});
	initializeSoundscaperDesktopProjectLibraryDatabase(database);
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	let nowMs = 0;
	const firstCatalog = catalog(database, 'first-owner', '1'.repeat(48), () => nowMs);
	const takeoverCatalog = catalog(database, 'takeover-owner', '2'.repeat(48), () => nowMs);
	firstCatalog.acceptHandshake(handshake);
	takeoverCatalog.acceptHandshake(handshake);
	const firstLease = firstCatalog.acquireLease({ ttlMs: 1_000 });
	const controller = new AbortController();
	let takeoverLease: SoundscaperDesktopProjectLibraryLease | null = null;
	const ids = ['3'.repeat(48), '4'.repeat(48)];
	const host = SoundscaperDesktopProjectLibraryPublicationHost.create({
		database,
		appDataPath,
		now: () => nowMs,
		randomId: () => {
			const id = ids.shift();
			if (id === undefined) throw new Error('Publication id fixture was exhausted');
			return id;
		},
		checkpoint: (phase: SoundscaperDesktopProjectLibraryPublicationCheckpoint) => {
			if (phase !== 'prepared' || takeoverLease !== null) return;
			nowMs = firstLease.expiresAtMs;
			takeoverLease = takeoverCatalog.acquireLease({ ttlMs: 1_000 });
			controller.abort(new Error('Simulated publication lease loss'));
		},
	});
	host.acceptHandshake(handshake);
	const project = createSoundscaperProject({
		id: 'lease-loss-publication',
		title: 'Lease loss publication',
	});

	await assert.rejects(host.publish({
		lease: firstLease,
		expectedMetadataRevision: 0,
		expectedProject: null,
		project,
		bodies: [],
	}, controller.signal), /simulated publication lease loss/iu);

	assert.notEqual(takeoverLease, null);
	const pending = database.prepare(`
		SELECT state, stages_json AS stagesJson
		FROM publication_journal WHERE state IN ('prepared', 'materialized')
	`).get() as { state: string; stagesJson: string } | undefined;
	assert.equal(pending?.state, 'prepared');
	const [stage] = JSON.parse(pending?.stagesJson ?? '[]') as [{
		stageRelativeFile: string;
		finalRelativeFile: string;
	}];
	const stagePath = join(host.paths.libraryRoot, stage.stageRelativeFile);
	await access(stagePath);

	const recovery = await host.recover({ lease: takeoverLease });

	assert.equal(recovery.outcome, 'committed');
	assert.equal(recovery.projectId, project.id);
	assert.equal(database.prepare(
		"SELECT state FROM publication_journal WHERE state = 'complete'",
	).get()?.state, 'complete');
	await access(join(host.paths.libraryRoot, stage.finalRelativeFile));
	await assert.rejects(access(stagePath), { code: 'ENOENT' });
});

for (const [phase, publicRevision] of [['prepared', 0], ['materialized', 0], ['committed', 1]] as const) {
	test(`publication cannot advance from ${phase} after its writer lease expires`, async (context) => {
		const fixture = await clockedPublication(context);
		fixture.atCheckpoint((completed) => { if (completed === phase) fixture.expire(); });
		await assert.rejects(fixture.host.publish(fixture.request), /writer lease/iu);
		assert.equal(fixture.database.prepare('SELECT revision FROM library_metadata').get()?.revision, publicRevision);
		assert.equal(fixture.database.prepare('SELECT state FROM publication_journal').get()?.state, phase);
	});
}

test('recovery cannot commit after its lease expires at materialization', async (context) => {
	const fixture = await clockedPublication(context);
	const interrupted = new Error('test interruption after journal prepare');
	fixture.atCheckpoint((phase) => { if (phase === 'prepared') throw interrupted; });
	await assert.rejects(fixture.host.publish(fixture.request), (error) => error === interrupted);
	fixture.atCheckpoint((phase) => { if (phase === 'materialized') fixture.expire(); });
	await assert.rejects(fixture.host.recover({ lease: fixture.request.lease }), /writer lease/iu);
	assert.equal(fixture.database.prepare('SELECT revision FROM library_metadata').get()?.revision, 0);
	assert.equal(fixture.database.prepare('SELECT state FROM publication_journal').get()?.state, 'materialized');
});

for (const damage of ['JSON', 'digest'] as const) {
	test(`Finish still authenticates changed predecessor journal ${damage}`, async context => {
		const fixture = await clockedPublication(context);
		const read = fixture.database.prepare(`SELECT previous_metadata_json AS json, previous_metadata_digest AS digest
			FROM publication_journal WHERE state = 'materialized'`);
		const write = fixture.database.prepare(`UPDATE publication_journal SET previous_metadata_json = ?, previous_metadata_digest = ?
			WHERE state = 'materialized'`);
		const journal: { restore?: () => void } = {};
		fixture.atCheckpoint(phase => {
			if (phase !== 'materialized') return;
			const row = read.get();
			assert.ok(typeof row?.json === 'string' && typeof row.digest === 'string');
			const { json, digest } = row;
			const changedJson = json.replace('"schemaVersion":1', '"schemaVersion":2');
			assert.notEqual(changedJson, json);
			assert.equal(Buffer.byteLength(changedJson), Buffer.byteLength(json));
			journal.restore = () => { assert.equal(write.run(json, digest).changes, 1); };
			assert.equal(write.run(damage === 'JSON' ? changedJson : json, damage === 'digest' ? '0'.repeat(64) : digest).changes, 1);
		});
		await assert.rejects(fixture.host.publish(fixture.request), /previous metadata journal digest is invalid/u);
		assert.equal(fixture.database.prepare('SELECT revision FROM library_metadata').get()?.revision, 0);
		assert.ok(journal.restore);
		journal.restore();
		fixture.atCheckpoint(() => undefined);
		assert.equal((await fixture.host.recover({ lease: fixture.request.lease })).outcome, 'committed');
		assert.equal(fixture.database.prepare('SELECT document_json FROM project_revisions').get()?.document_json,
			JSON.stringify(fixture.request.project));
	});
}

test('a clock rollback cannot make completed recovery predate journal preparation', async (context) => {
	const fixture = await clockedPublication(context);
	fixture.setTime(300);
	const interrupted = new Error('test interruption after journal prepare');
	fixture.atCheckpoint((phase) => { if (phase === 'prepared') throw interrupted; });
	await assert.rejects(fixture.host.publish(fixture.request), (error) => error === interrupted);
	fixture.setTime(100);
	assert.equal((await fixture.host.recover({ lease: fixture.request.lease })).outcome, 'committed');
	const journal = fixture.database.prepare('SELECT created_at_ms, completed_at_ms FROM publication_journal').get();
	assert.deepEqual({ ...journal }, { created_at_ms: 300, completed_at_ms: 300 });
});

test('native recovery retains the previous save when the wall clock rolls back across restart', async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-publication-history-clock-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const options = { appDataPath, handshake, onLeaseLost: () => undefined,
		owner: { product: 'soundscaper', processId: process.pid, instanceId: 'history-clock' },
		testControl: { checkpoint: null, leaseTtlMs: 30_000, renewIntervalMs: 10_000 },
	};
	let now = 100;
	context.mock.method(Date, 'now', () => now);
	let main = await SoundscaperDesktopProjectLibraryMain.start(options).catch(async (error: unknown) => {
		await rm(appDataPath, { recursive: true, force: true });
		throw error;
	});
	context.after(async () => { try { await main.close(); } finally { await rm(appDataPath, { recursive: true, force: true }); } });
	let session = main.openSession(handshake);
	let committed: Awaited<ReturnType<typeof session.finishPublication>> | null = null;
	let previousFile: string | undefined;
	const project = createSoundscaperProject({ id: 'history-clock-project', title: 'Saved mix' });
	for (let revision = 0; revision < 34; revision += 1) {
		if (revision === 32) {
			await main.close();
			now = 90;
			main = await SoundscaperDesktopProjectLibraryMain.start(options);
			session = main.openSession(handshake);
		}
		now = revision < 32 ? 100 + revision : 90 + (revision - 32);
		const publicationId = revision.toString(16).padStart(48, '0');
		await session.beginPublication({ publicationId, expectedMetadataRevision: committed?.metadataRevision ?? 0,
			expectedProject: committed ? { projectRevision: committed.project.projectRevision, projectSha256: committed.project.sha256 } : null,
			project: { ...project, revision, title: `Saved mix ${revision}` }, bodies: [] });
		committed = await session.finishPublication({ publicationId });
		if (revision === 32) previousFile = committed.project.metadataFile;
	}
	const retained = Array.from({ length: 32 }, (_, index) => 33 - index);
	assert.deepEqual(main.readProjectRecoveryCandidates(project.id).map(candidate => candidate.revision), retained);
	assert.ok(previousFile);
	const paths = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
	await access(join(paths.projectsRoot, previousFile));
	using database = new DatabaseSync(paths.databasePath, { readOnly: true });
	assert.deepEqual(database.prepare("SELECT project_revision FROM publication_journal WHERE state = 'complete' ORDER BY project_revision DESC")
		.all().map(row => row.project_revision), retained);
});

test('desktop startup renews the writer lease while recovering an interrupted publication', async (context) => {
	const fixture = await clockedPublication(context, true);
	const interrupted = new Error('test interruption after journal prepare');
	fixture.atCheckpoint((phase) => { if (phase === 'prepared') throw interrupted; });
	await assert.rejects(fixture.host.publish(fixture.request), (error) => error === interrupted);
	assert.equal(fixture.release(), true);
	const tick = delayedRecoveryClock(context);
	const main = await SoundscaperDesktopProjectLibraryMain.start(mainOptions(fixture.appDataPath, (phase) => {
		if (phase === 'materialized') tick();
	}));
	try {
		assert.equal(main.snapshot().writer.recovery.outcome, 'committed');
		assert.equal(main.snapshot().writer.recovery.publishedRevision, 1);
	}
	finally { await main.close(); }
});

test('desktop shutdown renews the writer lease while recovering an interrupted publication', async (context) => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-publication-shutdown-clock-'));
	context.after(() => rm(appDataPath, { recursive: true, force: true }));
	const tick = delayedRecoveryClock(context);
	const interrupted = new Error('test interruption after journal prepare');
	const main = await SoundscaperDesktopProjectLibraryMain.start(mainOptions(appDataPath, (phase) => {
		if (phase === 'prepared') throw interrupted;
		if (phase === 'materialized') tick();
	}));
	context.after(() => main.close().catch(() => undefined));
	const session = main.openSession(main.localHandshake);
	const publicationId = '4'.repeat(48);
	await session.beginPublication({
		publicationId, expectedMetadataRevision: 0, expectedProject: null,
		project: createSoundscaperProject({ id: 'shutdown-recovery', title: 'Shutdown recovery' }), bodies: [],
	});
	await assert.rejects(session.finishPublication({ publicationId }), (error) => error === interrupted);
	await main.close();
	using database = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(appDataPath).databasePath);
	assert.equal(database.prepare('SELECT state FROM publication_journal').get()?.state, 'complete');
});

function mainOptions(appDataPath: string, checkpoint: (phase: SoundscaperDesktopProjectLibraryPublicationCheckpoint) => void) {
	return {
		appDataPath, owner: { product: 'soundscaper', processId: 1, instanceId: 'recovery-clock' },
		handshake: createSoundscaperDesktopProjectLibraryHandshake(), onLeaseLost: () => undefined,
		testControl: { checkpoint, leaseTtlMs: 1_000, renewIntervalMs: 100 },
	};
}

function delayedRecoveryClock(context: test.TestContext): () => void {
	let now = 0;
	let heartbeat: (() => void) | undefined;
	const interval = globalThis.setInterval;
	context.mock.method(Date, 'now', () => now);
	context.mock.method(globalThis, 'setInterval', (callback: () => void, delay: number) => {
		if (delay === 100) heartbeat = callback;
		return interval(callback, 60_000);
	});
	return () => {
		now = 800;
		heartbeat?.();
		now = 1_001;
	};
}

async function clockedPublication(context: test.TestContext, disk = false) {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-publication-clock-'));
	const paths = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
	if (disk) await mkdir(paths.libraryRoot, { recursive: true });
	const database = new DatabaseSync(disk ? paths.databasePath : ':memory:');
	context.after(async () => {
		database.close();
		await rm(appDataPath, { recursive: true, force: true });
	});
	initializeSoundscaperDesktopProjectLibraryDatabase(database);
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	let now = 0;
	const writer = catalog(database, 'expiry-owner', '1'.repeat(48), () => now);
	writer.acceptHandshake(handshake);
	const lease = writer.acquireLease({ ttlMs: 1_000 });
	let checkpoint: (phase: SoundscaperDesktopProjectLibraryPublicationCheckpoint) => void = () => undefined;
	const host = SoundscaperDesktopProjectLibraryPublicationHost.create({
		database, appDataPath, now: () => now,
		checkpoint: (phase: SoundscaperDesktopProjectLibraryPublicationCheckpoint) => checkpoint(phase),
	});
	host.acceptHandshake(handshake);
	const project = createSoundscaperProject({ id: 'expiry-publication', title: 'Expiring publication' });
	return {
		appDataPath, host, database, request: { lease, project, expectedMetadataRevision: 0, expectedProject: null, bodies: [] },
		expire: () => { now = lease.expiresAtMs; },
		release: () => writer.releaseLease(lease),
		setTime: (time: number) => { now = time; },
		atCheckpoint: (next: typeof checkpoint) => { checkpoint = next; },
	};
}

function catalog(
	database: DatabaseSync,
	instanceId: string,
	leaseId: string,
	now: () => number,
): SoundscaperDesktopProjectLibraryCatalog {
	return SoundscaperDesktopProjectLibraryCatalog.create({
		database,
		owner: { product: 'soundscaper', processId: 1, instanceId },
		now,
		randomId: () => leaseId,
	});
}

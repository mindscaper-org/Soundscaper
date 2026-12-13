/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, rm } from 'node:fs/promises';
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

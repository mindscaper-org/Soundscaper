/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import test from 'node:test';

import {
	SOUNDSCAPER_DELIVERY_APPLICATION_ID,
	SOUNDSCAPER_DELIVERY_DATABASE_FILE_NAME,
	SOUNDSCAPER_DELIVERY_DATABASE_VERSION,
	SOUNDSCAPER_DELIVERY_LEASE_MS,
	SoundscaperDeliveryDatabaseError,
	acquireSoundscaperDeliveryWriterLease,
	assertSoundscaperDeliveryWriterLease,
	initializeSoundscaperDeliveryDatabase,
	releaseSoundscaperDeliveryWriterLease,
	renewSoundscaperDeliveryWriterLease,
} from '../desktop/soundscaper-delivery-database.ts';
import { SoundscaperDeliveryQueueRepository } from '../desktop/soundscaper-delivery-queue-repository.ts';
import { SoundscaperDeliveryService } from '../desktop/soundscaper-delivery-service.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { result } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { authority, deliveryClaimFixture } from './helpers/soundscaper-delivery-claim-fixture.ts';
import { createSoundscaperDeliveryFilesystemFixture } from './helpers/soundscaper-delivery-filesystem-fixture.ts';
import { createFixtureBytes } from './helpers/generated-fixture-arrays.ts';
import { allocateTestTempDirectory } from './helpers/test-temp-directory.ts';

const LEASE_ASSERTION = /SELECT active, lease_id, fencing_token, expires_at_ms/u;

test('Soundscaper delivery owns a separate durable v1 database', () => {
	assert.equal(SOUNDSCAPER_DELIVERY_DATABASE_FILE_NAME, 'soundscaper-delivery-services-v1.sqlite');
	assert.notEqual(SOUNDSCAPER_DELIVERY_APPLICATION_ID, 0x53434150);
	const database = open();
	assert.equal(pragma(database, 'application_id'), SOUNDSCAPER_DELIVERY_APPLICATION_ID);
	assert.equal(pragma(database, 'user_version'), SOUNDSCAPER_DELIVERY_DATABASE_VERSION);
	assert.equal(pragma(database, 'synchronous'), 2);
	const tables = database.prepare(
		"SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name",
	).all().map((row) => String((row as Record<string, unknown>).name));
	assert.deepEqual(tables, [
		'delivery_attempt_reports', 'delivery_events', 'delivery_publication_journal', 'delivery_queue',
		'delivery_queue_state', 'delivery_roots', 'delivery_writer_lease',
	]);
	database.close();
});

test('the delivery writer lease renews, fences stale owners, and permits expiry takeover', () => {
	const database = open();
	const first = acquireSoundscaperDeliveryWriterLease(database, {
		leaseId: 'lease-first', instanceId: 'instance-first', processId: 101, nowMs: 1_000,
	});
	assert.equal(first.fencingToken, 1);
	const renewed = renewSoundscaperDeliveryWriterLease(database, first, 2_000);
	assert.equal(renewed.expiresAtMs, 2_000 + SOUNDSCAPER_DELIVERY_LEASE_MS);
	assert.throws(() => acquireSoundscaperDeliveryWriterLease(database, {
		leaseId: 'lease-second', instanceId: 'instance-second', processId: 202, nowMs: 2_001,
	}), /Another process holds/u);
	const takeoverAt = renewed.expiresAtMs + 1;
	const second = acquireSoundscaperDeliveryWriterLease(database, {
		leaseId: 'lease-second', instanceId: 'instance-second', processId: 202, nowMs: takeoverAt,
	});
	assert.equal(second.fencingToken, 2);
	assert.throws(
		() => assertSoundscaperDeliveryWriterLease(database, renewed, takeoverAt + 1),
		/fenced/u,
	);
	assert.doesNotThrow(() => assertSoundscaperDeliveryWriterLease(database, second, takeoverAt + 1));
	assert.equal(releaseSoundscaperDeliveryWriterLease(database, renewed), false);
	assert.equal(releaseSoundscaperDeliveryWriterLease(database, second), true);
	database.close();
});

test('delivery startup retries a transient SQLite lock and restores the existing queue', async context => {
	const fixture = await deliveryClaimFixture(context, 0);
	await fixture.service.close();
	const databasePath = join(fixture.outputRoot, '..', 'delivery.sqlite');
	using locker = new DatabaseSync(databasePath);
	locker.exec('BEGIN IMMEDIATE');
	const exec = DatabaseSync.prototype.exec;
	let sawContention = false;
	const release = context.mock.method(DatabaseSync.prototype, 'exec', function (this: DatabaseSync, sql: string) {
		try { exec.call(this, sql); }
		catch (error) {
			if (this !== locker && sql === 'BEGIN IMMEDIATE' && !sawContention) {
				assert.match(String(error), /database is locked/u);
				sawContention = true;
				exec.call(locker, 'ROLLBACK');
			}
			throw error;
		}
	});
	const reopened = await SoundscaperDeliveryService.start({ databasePath,
		filesystem: createSoundscaperDeliveryFilesystemFixture(fixture.privateStagingRoot),
		readProjectIdentity: () => null,
	}).finally(() => { release.mock.restore(); });
	try {
		assert.equal(sawContention, true);
		assert.deepEqual(reopened.list().entries.map(({ jobId }) => jobId), fixture.jobs);
	} finally { await reopened.close(); }
});

test('delivery migration rechecks versions after another SQLite connection finishes initialization', async context => {
	const parent = await allocateTestTempDirectory('soundscaper-delivery-schema-race-');
	context.after(async () => rm(parent, { recursive: true, force: true }));
	const path = join(parent, 'delivery.sqlite');
	using earlier = new DatabaseSync(path);
	using later = new DatabaseSync(path);
	const exec = DatabaseSync.prototype.exec;
	let initialized = false;
	const interleave = context.mock.method(DatabaseSync.prototype, 'exec', function (this: DatabaseSync, sql: string) {
		if (this === later && sql === 'BEGIN IMMEDIATE' && !initialized) {
			assert.equal(initializeSoundscaperDeliveryDatabase(earlier), SOUNDSCAPER_DELIVERY_DATABASE_VERSION);
			initialized = true;
		}
		exec.call(this, sql);
	});
	try { assert.equal(initializeSoundscaperDeliveryDatabase(later), SOUNDSCAPER_DELIVERY_DATABASE_VERSION); }
	finally { interleave.mock.restore(); }
	assert.equal(initialized, true);
	assert.equal(pragma(later, 'application_id'), SOUNDSCAPER_DELIVERY_APPLICATION_ID);
	assert.equal(pragma(later, 'user_version'), SOUNDSCAPER_DELIVERY_DATABASE_VERSION);
});

test('checking an up-to-date delivery schema requires no SQLite writer lock', async context => {
	const parent = await allocateTestTempDirectory('soundscaper-delivery-schema-check-');
	context.after(async () => rm(parent, { recursive: true, force: true }));
	const path = join(parent, 'delivery.sqlite');
	using writer = new DatabaseSync(path);
	using reader = new DatabaseSync(path);
	initializeSoundscaperDeliveryDatabase(writer);
	writer.exec('BEGIN IMMEDIATE');
	try { assert.equal(initializeSoundscaperDeliveryDatabase(reader), SOUNDSCAPER_DELIVERY_DATABASE_VERSION); }
	finally { writer.exec('ROLLBACK'); }
});

test('ordinary delivery PCM writes and progress reuse the live writer lease statement', async context => {
	const prepare = DatabaseSync.prototype.prepare;
	let preparations = 0;
	const prepared = context.mock.method(DatabaseSync.prototype, 'prepare', function (this: DatabaseSync, sql: string) {
		if (LEASE_ASSERTION.test(sql)) preparations++;
		return prepare.call(this, sql);
	});
	const fixture = await deliveryClaimFixture(context, 0);
	const [jobId, nextJobId] = fixture.jobs;
	const claim = await fixture.claim(jobId);
	assert.ok(claim);
	const fileName = 'master.wav';
	const packets = 32;
	const packetBytes = 32 * 1_024;
	const audio = createFixtureBytes(packets * packetBytes, (index) => index % 251);
	const patched = new Uint8Array(32).fill(42);
	const { writeId } = await fixture.service.beginWrite({ claimId: claim.claimId, fileName, size: audio.byteLength, finalPrefixByteLength: 32 });
	let liveChecks = 0;
	const get = StatementSync.prototype.get;
	const checked = context.mock.method(StatementSync.prototype, 'get', function (this: StatementSync, ...parameters: Parameters<typeof get>) {
		if (LEASE_ASSERTION.test(this.sourceSQL)) liveChecks++;
		return get.call(this, ...parameters);
	});
	const initialPreparations = preparations;
	try {
		for (let index = 0; index < packets; index++) {
			fixture.service.updateProgress(claim.claimId, index / packets);
			const offset = index * packetBytes;
			assert.deepEqual(await fixture.service.writeChunk({ writeId, offset, bytes: audio.subarray(offset, offset + packetBytes) }), {
				nextOffset: offset + packetBytes,
			});
		}
	} finally { checked.mock.restore(); prepared.mock.restore(); }
	const packetPreparations = preparations - initialPreparations;
	using contender = new DatabaseSync(join(fixture.outputRoot, '..', 'delivery.sqlite'));
	const leaseRow = contender.prepare('SELECT expires_at_ms AS expiresAt FROM delivery_writer_lease WHERE singleton = 1');
	const changeExpiry = contender.prepare('UPDATE delivery_writer_lease SET expires_at_ms = ? WHERE singleton = 1');
	const lease = leaseRow.get();
	assert.ok(typeof lease?.expiresAt === 'number');
	changeExpiry.run(0);
	try {
		assert.throws(() => fixture.service.updateProgress(claim.claimId, 0.99), /lease expired/u);
		await assert.rejects(fixture.service.patchFinalPrefix({ writeId, bytes: new Uint8Array(32) }), /lease expired/u);
	} finally { changeExpiry.run(lease.expiresAt); }
	assert.equal(fixture.service.list({ currentProjectIdentity: claim.description.projectIdentity }).entries[0]?.progress, 31 / packets);
	await fixture.service.patchFinalPrefix({ writeId, bytes: patched });
	await fixture.service.finishWrite(writeId);
	const current = authority(claim.description);
	const completed = await fixture.service.complete({
		claimId: claim.claimId, report: result(claim.description, audio.byteLength).report,
		currentAuthority: current, revalidateAuthority: () => current,
	});
	assert.equal(completed.state, 'completed');
	audio.set(patched);
	assert.deepEqual(new Uint8Array(await readFile(join(fixture.outputRoot, fileName))), audio);
	const next = await fixture.claim(nextJobId);
	assert.ok(next);
	const latestLease = leaseRow.get();
	assert.ok(typeof latestLease?.expiresAt === 'number');
	const takeoverAt = latestLease.expiresAt + 1;
	const replacement = acquireSoundscaperDeliveryWriterLease(contender, {
		leaseId: 'replacement-lease', instanceId: 'replacement-instance', processId: 99, nowMs: takeoverAt,
	});
	assert.throws(() => fixture.service.updateProgress(next.claimId, 0.5), /lease was taken over/u);
	assert.equal(fixture.service.list({ currentProjectIdentity: next.description.projectIdentity }).entries[1]?.progress, 0);
	await fixture.service.close();
	assert.doesNotThrow(() => assertSoundscaperDeliveryWriterLease(contender, replacement, takeoverAt));
	assert.deepEqual({ liveChecks, packetPreparations, preparations }, { liveChecks: 5 * packets, packetPreparations: 0, preparations: 1 });
});

test('desktop queue refresh reuses page, pause, and attempt history statements while reading live values', async context => {
	const fixture = await deliveryClaimFixture(context, 0);
	const { service, jobs: [firstId, secondId] } = fixture;
	const first = await fixture.claim(firstId);
	assert.ok(first);
	const report = result(first.description).report;
	await service.fail(first.claimId, 'encode-failed', report);
	const second = await fixture.claim(secondId);
	assert.ok(second);
	const projectIdentity = second.description.projectIdentity;
	const observed = context.mock.method(DatabaseSync.prototype, 'prepare');
	const preparationCounts = () => {
		const sql = observed.mock.calls.map(({ arguments: [query] }) => query);
		return {
			pages: sql.filter(query => query.includes('AS has_more')).length,
			paused: sql.filter(query => query.includes('SELECT paused FROM delivery_queue_state')).length,
			history: sql.filter(query => query.includes('FROM delivery_attempt_reports') && query.includes('json_each')).length,
		};
	};
	try {
		assert.deepEqual(service.list({ cursor: '99', limit: 1, currentProjectIdentity: projectIdentity }), {
			entries: [], paused: false, nextCursor: null,
		});
		assert.deepEqual(preparationCounts(), { pages: 1, paused: 1, history: 0 });
		for (let refresh = 0; refresh < 12; refresh++) {
			const progress = refresh / 12;
			service.updateProgress(second.claimId, progress);
			const paused = refresh % 2 === 0;
			if (paused) service.pause(); else service.resume();
			const page = service.list({ limit: 1, currentProjectIdentity: projectIdentity });
			assert.equal(page.paused, paused);
			assert.equal(page.nextCursor, '0');
			assert.equal(page.entries[0]?.jobId, firstId);
			assert.equal(page.entries[0]?.state, 'failed');
			assert.deepEqual(page.entries[0]?.reportHistory, [{ attempt: 1, outcome: 'failed', failureCode: 'encode-failed', report }]);
			const next = service.list({ cursor: page.nextCursor, limit: 1, currentProjectIdentity: projectIdentity });
			assert.equal(next.paused, paused);
			assert.equal(next.nextCursor, null);
			assert.equal(next.entries[0]?.jobId, secondId);
			assert.equal(next.entries[0]?.progress, progress);
			assert.deepEqual(next.entries[0]?.reportHistory, []);
		}
		assert.deepEqual(preparationCounts(), { pages: 1, paused: 1, history: 1 });
		await service.fail(second.claimId, 'native-session-lost', report);
		const joinedPage = service.list({ limit: 2, currentProjectIdentity: projectIdentity });
		assert.deepEqual(joinedPage.entries.map(row => row.reportHistory[0]?.failureCode), ['encode-failed', 'native-session-lost']);
		assert.deepEqual(preparationCounts(), { pages: 1, paused: 1, history: 1 });
	} finally { observed.mock.restore(); }
});

test('ordinary dispatch reuses SQLite claim statements with live pause and running checks', async context => {
	const fixture = await deliveryClaimFixture(context, 0);
	const { service, outputRoot } = fixture;
	const jobIds = [...fixture.jobs];
	for (let index = 0; index < 6; index++) jobIds.push((await fixture.enqueue()).jobId);
	const wave = Buffer.from(encodeWav([Float32Array.of(0.5, 0.125), Float32Array.of(-0.5, -0.25)], {
		sampleRate: 48_000, bitDepth: 24, dither: 'none',
	}));
	const prepare = context.mock.method(DatabaseSync.prototype, 'prepare');
	try {
		for (const [index, jobId] of jobIds.entries()) {
			service.pause();
			assert.equal(await fixture.claim(), null);
			service.resume();
			const claim = await fixture.claim();
			assert.ok(claim);
			assert.equal(claim.jobId, jobId);
			assert.equal(await fixture.claim(), null);
			const fileName = `dispatch-${index}.wav`;
			const { writeId } = await service.beginWrite({ claimId: claim.claimId, fileName, size: wave.byteLength });
			await service.writeChunk({ writeId, offset: 0, bytes: wave });
			await service.finishWrite(writeId);
			const current = authority(claim.description);
			const report = result(claim.description, wave.byteLength, undefined, fileName).report;
			const complete = await service.complete({ claimId: claim.claimId, report,
				currentAuthority: current, revalidateAuthority: () => current });
			assert.deepEqual([complete.state, complete.attempt, complete.report], ['completed', 1, report]);
			assert.deepEqual(await readFile(join(outputRoot, fileName)), wave);
		}
	} finally { prepare.mock.restore(); }
	assert.deepEqual(service.events({ limit: 1_000 }).events.filter(({ type }) => type === 'claimed').map(({ jobId }) => jobId), jobIds);
	const sql = prepare.mock.calls.map(({ arguments: [query] }) => query.replace(/\s+/gu, ' ').trim());
	assert.deepEqual({
		eligibility: sql.filter(query => query.includes("NOT EXISTS (SELECT 1 FROM delivery_queue WHERE state = 'running')")).length,
		claim: sql.filter(query => query.startsWith("UPDATE delivery_queue SET state = 'running', claim_id = ?, attempt = attempt + 1")).length,
	}, { eligibility: 1, claim: 1 });
});

test('writer lease assertions reprepare after reopening the same SQLite owner', () => {
	using database = open();
	const first = acquireSoundscaperDeliveryWriterLease(database, {
		leaseId: 'first-epoch', instanceId: 'first-instance', processId: 101, nowMs: 1_000,
	});
	assert.doesNotThrow(() => assertSoundscaperDeliveryWriterLease(database, first, 1_000));
	database.close();
	assert.throws(() => assertSoundscaperDeliveryWriterLease(database, first, 1_001), /not open|finalized/u);
	database.open();
	initializeSoundscaperDeliveryDatabase(database);
	const second = acquireSoundscaperDeliveryWriterLease(database, {
		leaseId: 'second-epoch', instanceId: 'second-instance', processId: 202, nowMs: 2_000,
	});
	assert.throws(() => assertSoundscaperDeliveryWriterLease(database, first, 2_000), /taken over/u);
	assert.doesNotThrow(() => assertSoundscaperDeliveryWriterLease(database, second, 2_000));
});

test('delivery database initialization is idempotent and refuses other or newer files', () => {
	const database = open();
	assert.equal(initializeSoundscaperDeliveryDatabase(database), 4);
	database.close();

	const unrelated = new DatabaseSync(':memory:');
	unrelated.exec('PRAGMA application_id = 1397048144');
	assert.throws(() => initializeSoundscaperDeliveryDatabase(unrelated), /another application/u);
	unrelated.close();

	const newer = new DatabaseSync(':memory:');
	newer.exec(`PRAGMA application_id = ${SOUNDSCAPER_DELIVERY_APPLICATION_ID}`);
	newer.exec('PRAGMA user_version = 99');
	assert.throws(
		() => initializeSoundscaperDeliveryDatabase(newer),
		SoundscaperDeliveryDatabaseError,
	);
	newer.close();
});

test('numbered migrations add recovery, current reports, and append-only attempt history without replacing v1', () => {
	const database = open();
	database.exec('ALTER TABLE delivery_queue DROP COLUMN staging_recovery_token');
	database.exec('ALTER TABLE delivery_queue DROP COLUMN report_json');
	database.exec('DROP TABLE delivery_attempt_reports');
	database.exec('PRAGMA user_version = 1');
	assert.equal(initializeSoundscaperDeliveryDatabase(database), 4);
	const columns = database.prepare('PRAGMA table_info(delivery_queue)').all()
		.map((row) => String((row as Record<string, unknown>).name));
	assert.equal(columns.filter((name) => name === 'staging_recovery_token').length, 1);
	assert.equal(columns.filter((name) => name === 'report_json').length, 1);
	const history = database.prepare("SELECT sql FROM sqlite_schema WHERE name = 'delivery_attempt_reports'")
		.get() as Readonly<{ sql: string }>;
	assert.match(history.sql, /STRICT/iu);
	assert.match(history.sql, /PRIMARY KEY\s*\(job_id, attempt\)/iu);
	assert.equal(initializeSoundscaperDeliveryDatabase(database), 4);
	database.close();
});

test('a populated delivery database indexes saved queue pages and active-project claims', context => {
	const database = open();
	context.after(() => database.close());
	database.exec('DROP INDEX IF EXISTS delivery_queue_page');
	database.exec('DROP INDEX IF EXISTS delivery_queue_project_dispatch');
	const grantId = 'a'.repeat(48);
	database.prepare(`INSERT INTO delivery_roots
		(grant_id, root_path, volume_identity, directory_identity, authorized_at_ms)
		VALUES (?, '/outputs', 'volume', 'directory', 0)`).run(grantId);
	database.prepare(`WITH RECURSIVE positions(position) AS (
			SELECT 0 UNION ALL SELECT position + 1 FROM positions WHERE position < 1023
		)
		INSERT INTO delivery_queue (job_id, description_json, label, project_id, project_revision,
			project_sha256, destination_grant_id, state, position, attempt, created_at_ms, updated_at_ms)
		SELECT printf('%048d', position), '{}', 'Export',
			CASE WHEN position IN (1020, 1022, 1023) THEN 'active-project' ELSE 'other-project' END, 1, ?, ?,
			CASE WHEN position = 1023 THEN 'cancelled' ELSE 'queued' END, position, 0, 0, 0
		FROM positions`).run('b'.repeat(64), grantId);
	assert.equal(initializeSoundscaperDeliveryDatabase(database), SOUNDSCAPER_DELIVERY_DATABASE_VERSION);
	const lease = acquireSoundscaperDeliveryWriterLease(database, {
		leaseId: 'page-lease', instanceId: 'page-instance', processId: 101, nowMs: 1,
	});
	const prepare = database.prepare.bind(database);
	let pageSql = '';
	let claimSql = '';
	context.mock.method(database, 'prepare', (sql: string) => {
		if (sql.startsWith('SELECT job_id FROM delivery_queue')) claimSql = sql;
		else if (sql.includes('ORDER BY position')) pageSql = sql;
		return prepare(sql);
	});
	const repository = new SoundscaperDeliveryQueueRepository(database, () => lease, () => 1);
	const page = repository.page(1019, 2);
	assert.deepEqual(page.rows.map(row => row.position), [1020, 1021]);
	assert.equal(page.hasMore, true);
	const lastPage = repository.page(1021, 2);
	assert.deepEqual(lastPage.rows.map(row => row.position), [1022, 1023]);
	assert.equal(lastPage.hasMore, false);
	assert.ok(pageSql);
	const plan = prepare(`EXPLAIN QUERY PLAN ${pageSql}`).all(1019, 2, 1019, 2).map(row => row.detail).join('\n');
	assert.match(plan, /SEARCH delivery_queue USING INDEX delivery_queue_page/u);
	assert.match(plan, /SEARCH delivery_queue USING COVERING INDEX delivery_queue_page/u);
	assert.doesNotMatch(plan, /TEMP B-TREE/u);
	const candidates = [...repository.claimCandidates('active-project')];
	assert.deepEqual(candidates.map(({ job_id }) => Number(job_id)), [1020, 1022]);
	assert.ok(claimSql);
	const claimPlan = prepare(`EXPLAIN QUERY PLAN ${claimSql}`).all('active-project').map(row => row.detail).join('\n');
	assert.match(claimPlan, /SEARCH delivery_queue USING INDEX delivery_queue_project_dispatch \(project_id=\?\)/u);
	assert.doesNotMatch(claimPlan, /TEMP B-TREE/u);
});

function open() {
	const database = new DatabaseSync(':memory:');
	initializeSoundscaperDeliveryDatabase(database);
	return database;
}

function pragma(database: DatabaseSync, name: string) {
	return Number((database.prepare(`PRAGMA ${name}`).get() as Record<string, unknown>)[name]);
}

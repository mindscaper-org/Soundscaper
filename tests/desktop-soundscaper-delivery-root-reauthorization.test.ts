/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync, StatementSync, type SQLInputValue } from 'node:sqlite';
import test from 'node:test';

import { observeSoundscaperDeliveryRoot } from '../desktop/soundscaper-delivery-root.ts';
import { SoundscaperDeliveryService } from '../desktop/soundscaper-delivery-service.ts';
import { createSoundscaperDeliveryDescriptionV1 } from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import { createSoundscaperPersistentAudioDeliveryPlanV1 } from '../src/common/editor/soundscaper-persistent-delivery-plan-v1.ts';
import { deferred } from './helpers/async-test-control.ts';
import { PROJECT } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { admission, authority, completeDelivery, deliveryClaimFixture, deliveryDescription, sealDelivery } from './helpers/soundscaper-delivery-claim-fixture.ts';
import { createSoundscaperDeliveryFilesystemFixture } from './helpers/soundscaper-delivery-filesystem-fixture.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';
import { allocateTestTempDirectory } from './helpers/test-temp-directory.ts';

test('a late native root reauthorization leaves the newest revocation in force', async context => {
	const output = await allocateTestTempDirectory('soundscaper-reauthorize-');
	const databasePath = join(output, 'delivery.sqlite');
	let onObservation: (() => Promise<void>) | undefined;
	const service = await SoundscaperDeliveryService.start({
		databasePath, now: () => 50_000, readProjectIdentity: () => PROJECT,
		filesystem: createSoundscaperDeliveryFilesystemFixture(join(output, 'private')),
		async observeRoot(path) {
			const pause = onObservation;
			onObservation = undefined;
			const observed = await observeSoundscaperDeliveryRoot(path);
			await pause?.();
			return observed;
		},
	}).catch(async (error: unknown) => { await rm(output, { recursive: true, force: true }); throw error; });
	context.after(async () => {
		try { await service.close(); }
		finally { await rm(output, { recursive: true, force: true }); }
	});
	const { grantId } = await service.authorizeRoot(output);
	const description = createSoundscaperDeliveryDescriptionV1({
		label: 'Destination authority', projectIdentity: PROJECT, destinationGrantId: grantId,
		plan: createSoundscaperPersistentAudioDeliveryPlanV1({
			settings: { format: 'wav', sampleRate: 48_000 }, exportPlan: { format: 'wav', sampleRate: 48_000, range: 'project' },
		}),
	});
	const job = await service.enqueue(description, null, {
		projectIdentity: PROJECT, planFingerprints: [description.planFingerprint], saved: true, clean: true, named: true,
	});
	using database = new DatabaseSync(databasePath);
	const root = database.prepare('SELECT revoked_at_ms FROM delivery_roots WHERE grant_id = ?');
	const state = () => service.list({ currentProjectIdentity: PROJECT }).entries.find(({ jobId }) => jobId === job.jobId)?.state;
	const reauthorize = () => service.reauthorizeRoot(grantId, output);
	const revoke = async () => { assert.equal(await service.revokeRoot(grantId), true); };

	async function refuseLateReauthorization(interleave: () => Promise<void>): Promise<void> {
		let reportObserved!: () => void;
		let release!: () => void;
		const observed = new Promise<void>(resolve => { reportObserved = resolve; });
		const held = new Promise<void>(resolve => { release = resolve; });
		onObservation = async () => { reportObserved(); await held; };
		const stale = reauthorize();
		try {
			await Promise.race([observed, stale]);
			await interleave();
		} finally { release(); await Promise.allSettled([stale]); }
		await assert.rejects(stale, /root authorization changed/u);
		assert.equal(typeof root.get(grantId)?.revoked_at_ms, 'number');
		assert.equal(state(), 'needs-authorization');
	}

	assert.equal(state(), 'queued');
	await refuseLateReauthorization(revoke);
	await refuseLateReauthorization(async () => {
		assert.deepEqual(await reauthorize(), { grantId });
		assert.equal(state(), 'queued');
		await revoke();
	});
	assert.deepEqual(await reauthorize(), { grantId });
	assert.equal(root.get(grantId)?.revoked_at_ms, null);
	assert.equal(state(), 'queued');
	assert.equal(service.events().events.filter(({ type }) => type === 'root-reauthorized').length, 2);
});

test('repeating pause, resume, and destination revocation adds no queue events', async context => {
	const { service, jobs, grantId } = await deliveryClaimFixture(context, 0);
	const { nextSequence: initial } = service.events();
	service.resume();
	service.pause();
	assert.equal(service.list().paused, true);
	service.pause();
	service.resume();
	assert.equal(service.list().paused, false);
	service.resume();
	assert.equal(await service.revokeRoot(grantId), true);
	assert.equal(await service.revokeRoot(grantId), false);
	assert.equal(await service.revokeRoot('0'.repeat(48)), false);

	const events = service.events({ afterSequence: initial });
	assert.deepEqual(events.events.map(({ type, jobId, state }) => [type, jobId, state]), [
		['paused', null, null],
		['resumed', null, null],
		['root-revoked', null, null],
		...jobs.map(jobId => ['state-changed', jobId, 'needs-authorization']),
	]);
	assert.equal(events.nextSequence, initial + 5);
	assert.deepEqual(service.events({ afterSequence: events.nextSequence }), {
		events: [], nextSequence: events.nextSequence, hasMore: false,
	});
	assert.deepEqual(service.list({ currentProjectIdentity: PROJECT }).entries.map(({ jobId, state }) => [jobId, state]),
		jobs.map(jobId => [jobId, 'needs-authorization']));
});

test('reauthorizing unjournaled delivery attempts reads no saved plan or report payloads', async context => {
	const fixture = await deliveryClaimFixture(context, 0);
	const { service, grantId, outputRoot, jobs } = fixture;
	const description = createSoundscaperDeliveryDescriptionV1({
		label: 'Programme', projectIdentity: PROJECT, destinationGrantId: grantId,
		plan: createSoundscaperPersistentAudioDeliveryPlanV1({
			settings: { format: 'wav', programmeNotes: '音形'.repeat(8_192) },
			exportPlan: { format: 'wav', sampleRate: 48_000, range: 'project' },
		}),
	});
	const bulk = await service.enqueueBatch({
		items: createFixtureArray(10, () => ({ description, batch: null })),
		admission: { ...admission(description), planFingerprints: createFixtureArray(10, () => description.planFingerprint) },
	});
	const claim = await fixture.claim(jobs[0]);
	assert.ok(claim);
	await sealDelivery(service, claim.claimId);
	assert.equal(await service.revokeRoot(grantId), true);

	const bytes = { candidates: 0, liveAttempts: 0 };
	const payloadBytes = (row: Record<string, unknown> | undefined): number =>
		[row?.description_json, row?.report_json, row?.result_json, row?.batch_member_json]
			.reduce<number>((total, value) => typeof value === 'string' ? total + Buffer.byteLength(value) : total, 0);
	const all: (this: StatementSync, ...args: SQLInputValue[]) => ReturnType<StatementSync['all']> = StatementSync.prototype.all;
	const get: (this: StatementSync, ...args: SQLInputValue[]) => ReturnType<StatementSync['get']> = StatementSync.prototype.get;
	const candidates = context.mock.method(StatementSync.prototype, 'all', function (this: StatementSync, ...args: SQLInputValue[]) {
		const rows = all.call(this, ...args);
		if (this.sourceSQL.includes('FROM delivery_queue WHERE destination_grant_id = ?')) {
			for (const row of rows) bytes.candidates += payloadBytes(row);
		}
		return rows;
	});
	const attempts = context.mock.method(StatementSync.prototype, 'get', function (this: StatementSync, ...args: SQLInputValue[]) {
		const row = get.call(this, ...args);
		if (this.sourceSQL.includes('FROM delivery_queue WHERE job_id = ?')) bytes.liveAttempts += payloadBytes(row);
		return row;
	});
	try { assert.deepEqual(await service.reauthorizeRoot(grantId, outputRoot), { grantId }); }
	finally { attempts.mock.restore(); candidates.mock.restore(); }

	const expected = [...jobs, ...bulk.map(row => row.jobId)].map((jobId, index) => [jobId, 'queued', index === 0 ? 1 : 0]);
	assert.deepEqual(service.list({ currentProjectIdentity: PROJECT }).entries.map(({ jobId, state, attempt }) => [jobId, state, attempt]), expected);
	assert.equal(fixture.recoveryRemovalCount(), 1);
	assert.deepEqual(await readdir(fixture.privateStagingRoot), []);
	context.diagnostic(`Queued delivery payload bytes read during reauthorization: ${JSON.stringify(bytes)}`);
	assert.deepEqual(bytes, { candidates: 0, liveAttempts: 0 });
});

test('destination reauthorization requeues other deliveries when one queue update fails', async context => {
	const { service, jobs, claim, grantId, outputRoot } = await deliveryClaimFixture(context, 0);
	assert.equal(await service.revokeRoot(grantId), true);
	using database = new DatabaseSync(join(dirname(outputRoot), 'delivery.sqlite'));
	database.exec(`
		CREATE TRIGGER interrupted_reauthorization BEFORE UPDATE OF state ON delivery_queue
		WHEN OLD.position = 0 AND OLD.state = 'needs-authorization' AND NEW.state = 'queued'
		BEGIN SELECT RAISE(ABORT, 'queue state update failed'); END
	`);
	await assert.rejects(service.reauthorizeRoot(grantId, outputRoot), /queue state update failed/u);
	const states = () => service.list({ currentProjectIdentity: PROJECT }).entries.map(({ jobId, state }) => [jobId, state]);
	assert.deepEqual(states(), [[jobs[0], 'needs-authorization'], [jobs[1], 'queued']]);
	const ready = await claim(jobs[1]);
	assert.ok(ready);
	await sealDelivery(service, ready.claimId);
	assert.equal((await completeDelivery(service, ready)).state, 'completed');
	assert.deepEqual(new Uint8Array(await readFile(join(outputRoot, 'preflight.wav'))), Uint8Array.of(1, 2, 3, 4));
	database.exec('DROP TRIGGER interrupted_reauthorization');
	assert.deepEqual(await service.reauthorizeRoot(grantId, outputRoot), { grantId });
	assert.deepEqual(states(), [[jobs[0], 'queued'], [jobs[1], 'completed']]);
});

for (const oldCleanupFailed of [false, true]) {
	test(`reauthorization keeps waiting for its own cleanup after an older receipt, failed=${oldCleanupFailed}`, { timeout: 10_000 }, async context => {
		const root = await allocateTestTempDirectory('soundscaper-overlapping-reauthorization-');
		const output = join(root, 'output');
		await mkdir(output);
		const filesystem = createSoundscaperDeliveryFilesystemFixture(join(root, 'private'));
		const older = { entered: deferred<void>(), release: deferred<void>() };
		const newer = { entered: deferred<void>(), release: deferred<void>() };
		const gates = [older, newer];
		const service = await SoundscaperDeliveryService.start({
			databasePath: join(root, 'delivery.sqlite'), readProjectIdentity: () => PROJECT,
			filesystem: {
				...filesystem,
				async removeRecovered(...args) {
					const receipt = await filesystem.removeRecovered(...args);
					const gate = gates.shift();
					if (gate) {
						gate.entered.resolve();
						await gate.release.promise;
					}
					if (gate === older && oldCleanupFailed) throw new Error('The previous cleanup receipt was lost.');
					return receipt;
				},
			},
		});
		context.after(async () => {
			older.release.resolve();
			newer.release.resolve();
			try { await service.close(); } finally { await rm(root, { force: true, recursive: true }); }
		});
		const { grantId } = await service.authorizeRoot(output);
		const description = deliveryDescription(grantId);
		const job = await service.enqueue(description, null, admission(description));
		const current = authority(description);
		const claim = await service.claimNext(current, job.jobId);
		assert.ok(claim);
		await sealDelivery(service, claim.claimId);
		assert.equal(await service.revokeRoot(grantId), true);

		const state = () => service.list({ currentProjectIdentity: PROJECT }).entries[0]?.state;
		const first = service.reauthorizeRoot(grantId, output);
		let second: ReturnType<typeof service.reauthorizeRoot> | undefined;
		try {
			await Promise.race([older.entered.promise, first.then(() => assert.fail('The older cleanup did not wait for its receipt.'))]);
			second = service.reauthorizeRoot(grantId, output);
			await Promise.race([newer.entered.promise, second.then(() => assert.fail('The newer cleanup did not wait for its receipt.'))]);
			older.release.resolve();
			assert.deepEqual(await first, { grantId });
			assert.equal(state(), 'needs-authorization');
		} finally {
			older.release.resolve();
			newer.release.resolve();
			await Promise.allSettled([first, second]);
		}
		assert.deepEqual(await second, { grantId });
		assert.equal(state(), 'queued');
		assert.deepEqual(service.events().events.filter(({ state: eventState }) => eventState === 'failed'), []);
	});
}

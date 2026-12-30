/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync, StatementSync, type SQLInputValue } from 'node:sqlite';
import test from 'node:test';
import { SOUNDSCAPER_DELIVERY_LEASE_MS } from '../desktop/soundscaper-delivery-database.ts';
import { SoundscaperDeliveryService } from '../desktop/soundscaper-delivery-service.ts';
import { createSoundscaperDeliveryDescriptionV1 } from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import { createSoundscaperPersistentAudioDeliveryPlanV1 } from '../src/common/editor/soundscaper-persistent-delivery-plan-v1.ts';
import { deferred, remainsPending, settle } from './helpers/async-test-control.ts';
import { PROJECT, result } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { admission, authority, completeDelivery, deliveryClaimFixture, deliveryDescription, sealDelivery } from './helpers/soundscaper-delivery-claim-fixture.ts';
import { createSoundscaperDeliveryFilesystemFixture } from './helpers/soundscaper-delivery-filesystem-fixture.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';
import { allocateTestTempDirectory } from './helpers/test-temp-directory.ts';

void test('delivery shutdown rejects a new stage before observing its destination', async context => {
	const fixture = await deliveryClaimFixture(context, 1);
	const claim = await fixture.claim(fixture.jobs[0]);
	assert.ok(claim);
	fixture.gateRevalidation();
	const closing = fixture.service.close();
	const opening = assert.rejects(fixture.service.beginWrite({
		claimId: claim.claimId, fileName: 'master.wav', size: 4,
	}), /delivery service is closing/u);
	const preflightReads = fixture.revalidationCount();
	fixture.releaseRevalidation();
	await Promise.all([opening, closing]);
	assert.equal(preflightReads, 0);
	await assert.rejects(readdir(fixture.privateStagingRoot), { code: 'ENOENT' });
	assert.deepEqual(await readdir(fixture.outputRoot), []);
});

void test('delivery shutdown waits for an explicit write abort to clear its staging record', async context => {
	const fixture = await deliveryClaimFixture(context, 1);
	const claim = await fixture.claim(fixture.jobs[0]);
	assert.ok(claim);
	fixture.gateAbortReceipt();
	const { writeId } = await fixture.service.beginWrite({ claimId: claim.claimId, fileName: 'master.wav', size: 4 });
	await fixture.service.writeChunk({ writeId, offset: 0, bytes: Uint8Array.of(1, 2) });
	const aborting = fixture.service.abortWrite(writeId);
	await fixture.aborting;
	fixture.gateRevalidation();
	const closing = fixture.service.close();
	try {
		await settle(2);
		assert.equal(fixture.revalidationCount(), 0, 'shutdown recovered the claim before the abort receipt settled');
	} finally {
		fixture.releaseAbortReceipt();
		fixture.releaseRevalidation();
		await Promise.allSettled([aborting, closing]);
	}
	await Promise.all([aborting, closing]);
	assert.deepEqual(await readdir(fixture.privateStagingRoot), []);
});

for (const state of ['cancelled', 'queued', 'failed'] as const) {
	void test(`delivery settlement as ${state} waits for an explicit write abort`, async context => {
		const fixture = await deliveryClaimFixture(context, 1);
		const jobId = fixture.jobs[0];
		const claim = await fixture.claim(jobId);
		assert.ok(claim);
		fixture.gateAbortReceipt();
		const { writeId } = await fixture.service.beginWrite({ claimId: claim.claimId, fileName: 'master.wav', size: 4 });
		await fixture.service.writeChunk({ writeId, offset: 0, bytes: Uint8Array.of(1, 2) });
		const aborting = fixture.service.abortWrite(writeId);
		await fixture.aborting;
		fixture.gateRemovalReceipt();
		const settling = state === 'cancelled' ? fixture.service.cancel(jobId)
			: state === 'queued' ? fixture.service.releaseClaim(claim.claimId) : fixture.service.fail(claim.claimId);
		try {
			assert.equal(await remainsPending(settling), true);
			assert.equal(fixture.recoveryRemovalCount(), 0, 'settlement must wait before attempting recovery removal');
		} finally {
			fixture.releaseAbortReceipt();
			fixture.releaseRemovalReceipt();
			await Promise.allSettled([aborting, settling]);
		}
		await Promise.all([aborting, settling]);
		assert.equal(fixture.recoveryRemovalCount(), 0);
		assert.equal(fixture.service.list({ currentProjectIdentity: PROJECT }).entries.find(entry => entry.jobId === jobId)?.state, state);
		assert.deepEqual(await readdir(fixture.privateStagingRoot), []);
		assert.deepEqual(await readdir(fixture.outputRoot), []);
	});
}

for (const restart of [false, true]) {
	void test(`delivery recovery reads only staging fields for interrupted claims, restart=${restart}`, async context => {
		let now = 15_000;
		const { service, grantId, outputRoot, privateStagingRoot } = await deliveryClaimFixture(context, 0, () => now);
		const description = createSoundscaperDeliveryDescriptionV1({
			label: 'Programme', projectIdentity: PROJECT, destinationGrantId: grantId,
			plan: createSoundscaperPersistentAudioDeliveryPlanV1({
				settings: { format: 'wav', programmeNotes: '音形'.repeat(8_192) },
				exportPlan: { format: 'wav', sampleRate: 48_000, range: 'project' },
			}),
		});
		const queued = await service.enqueue(description, null, admission(description));
		const current = authority(description);
		const first = await service.claimNext(current, queued.jobId);
		assert.ok(first);
		const report = {
			...result(description).report,
			items: createFixtureArray(192, (clip) => ({
				code: 'rendered-source', severity: 'info' as const, disposition: 'preserved' as const,
				scope: { clip }, data: { details: 'Recorded output from the exact authored source.' },
			})),
			counts: { preserved: 192, missing: 0, converted: 0, omitted: 0 },
		};
		await service.fail(first.claimId, 'encode-failed', report);
		service.retry(queued.jobId);
		const interrupted = await service.claimNext(current, queued.jobId);
		assert.ok(interrupted);
		await sealDelivery(service, interrupted.claimId);
		assert.equal((await readdir(privateStagingRoot)).length, 1);
		const databasePath = join(dirname(outputRoot), 'delivery.sqlite');
		if (restart) {
			now += SOUNDSCAPER_DELIVERY_LEASE_MS + 1;
			await service.close();
			assert.equal((await readdir(privateStagingRoot)).length, 1);
		}

		const transferred = { rows: 0, description: 0, report: 0 };
		const all: (this: StatementSync, ...args: SQLInputValue[]) => ReturnType<StatementSync['all']> = StatementSync.prototype.all;
		const observed = context.mock.method(StatementSync.prototype, 'all', function (this: StatementSync, ...args: SQLInputValue[]) {
			const rows = all.call(this, ...args);
			if (this.sourceSQL.includes("FROM delivery_queue WHERE state = 'running'")) {
				for (const row of rows) {
					transferred.rows++;
					if (typeof row.description_json === 'string') transferred.description += Buffer.byteLength(row.description_json);
					if (typeof row.report_json === 'string') transferred.report += Buffer.byteLength(row.report_json);
				}
			}
			return rows;
		});
		try {
			if (restart) {
				const recovered = await SoundscaperDeliveryService.start({
					databasePath, now: () => now, readProjectIdentity: () => PROJECT,
					filesystem: createSoundscaperDeliveryFilesystemFixture(privateStagingRoot),
				});
				await recovered.close();
			} else await service.close();
		} finally { observed.mock.restore(); }
		using database = new DatabaseSync(databasePath, { readOnly: true });
		const row = database.prepare('SELECT state, attempt, report_json FROM delivery_queue WHERE job_id = ?').get(queued.jobId);
		assert.equal(row?.state, 'queued');
		assert.equal(row.attempt, 2);
		assert.deepEqual(JSON.parse(String(row.report_json)), report);
		assert.deepEqual(await readdir(privateStagingRoot), []);
		context.diagnostic(`Running row transfers during recovery: ${JSON.stringify(transferred)}`);
		assert.deepEqual(transferred, { rows: 1, description: 0, report: 0 });
	});
}

void test('an interrupted delivery keeps its stage authority through temporary cleanup failures', async context => {
	let now = 15_000;
	const { service, grantId, outputRoot, privateStagingRoot } = await deliveryClaimFixture(context, 0, () => now);
	const request = deliveryDescription(grantId);
	const current = authority(request);
	const { jobId } = await service.enqueue(request, null, admission(request));
	const claim = await service.claimNext(current, jobId);
	assert.ok(claim);
	await sealDelivery(service, claim.claimId);
	const staged = await readdir(privateStagingRoot);
	assert.equal(staged.length, 1);
	now += SOUNDSCAPER_DELIVERY_LEASE_MS + 1;
	await service.close();
	const databasePath = join(dirname(outputRoot), 'delivery.sqlite');
	using database = new DatabaseSync(databasePath, { readOnly: true });
	const stage = database.prepare('SELECT staging_name, staging_recovery_token FROM delivery_queue WHERE job_id = ?');
	const recorded = stage.get(jobId);
	assert.ok(recorded?.staging_recovery_token);
	const filesystem = createSoundscaperDeliveryFilesystemFixture(privateStagingRoot);
	let cleanupUnavailable: 'before' | 'after' | null = 'before';
	const recovered = await SoundscaperDeliveryService.start({
		databasePath, now: () => now, readProjectIdentity: () => PROJECT,
		filesystem: {
			...filesystem,
			async removeRecovered(...args) {
				if (cleanupUnavailable === 'before') throw new Error('Temporary staging cleanup failure');
				const removed = await filesystem.removeRecovered(...args);
				if (cleanupUnavailable === 'after') throw new Error('Temporary cleanup acknowledgement failure');
				return removed;
			},
		},
	});
	try {
		for (const phase of ['before', 'after'] as const) {
			if (phase === 'after') {
				cleanupUnavailable = phase;
				await recovered.reauthorizeRoot(grantId, outputRoot);
			}
			const entry = recovered.list().entries.find(entry => entry.jobId === jobId);
			assert.equal(entry?.state, 'needs-authorization');
			assert.equal(entry.lastFailureCode, 'staging-cleanup-unavailable');
			assert.equal(entry.attempt, 1);
			assert.deepEqual(stage.get(jobId), recorded);
			assert.deepEqual(await readdir(privateStagingRoot), phase === 'before' ? staged : []);
			assert.equal(await recovered.claimNext(current, jobId), null);
		}
		cleanupUnavailable = null;
		await recovered.reauthorizeRoot(grantId, outputRoot);
		const retry = await recovered.claimNext(current, jobId);
		assert.ok(retry);
		await sealDelivery(recovered, retry.claimId);
		const completed = await completeDelivery(recovered, retry);
		assert.equal(completed.state, 'completed');
		assert.equal(completed.attempt, 2);
		assert.deepEqual(await readdir(outputRoot), ['preflight.wav']);
		assert.deepEqual(new Uint8Array(await readFile(join(outputRoot, 'preflight.wav'))), Uint8Array.of(1, 2, 3, 4));
		assert.deepEqual(await readdir(privateStagingRoot), []);
	} finally { await recovered.close(); }
});

for (const [action, expectedState] of [
	['cancel', 'cancelled'], ['release', 'queued'], ['fail', 'failed'], ['revoke', 'needs-authorization'],
] as const) {
	void test(`delivery shutdown joins an in-flight ${action} before recovering the queue`, async context => {
		const fixture = await deliveryClaimFixture(context, 1);
		const job = fixture.jobs[0];
		const claim = await fixture.claim(job);
		assert.ok(claim);
		fixture.gateAbortReceipt();
		const { writeId } = await fixture.service.beginWrite({ claimId: claim.claimId, fileName: 'master.wav', size: 4 });
		await fixture.service.writeChunk({ writeId, offset: 0, bytes: Uint8Array.of(1, 2) });
		const retiring = action === 'cancel' ? fixture.service.cancel(job)
			: action === 'release' ? fixture.service.releaseClaim(claim.claimId)
				: action === 'fail' ? fixture.service.fail(claim.claimId) : fixture.service.revokeRoot(fixture.grantId);
		await fixture.aborting;
		fixture.gateRevalidation();
		let closed = false;
		const closing = fixture.service.close().then(() => { closed = true; });
		try {
			await settle(2);
			assert.deepEqual({ closed, recoveryReads: fixture.revalidationCount() }, { closed: false, recoveryReads: 0 });
		} finally {
			fixture.releaseAbortReceipt();
			fixture.releaseRevalidation();
			await Promise.allSettled([retiring, closing]);
		}
		await Promise.all([retiring, closing]);
		assert.equal(fixture.revalidationCount(), 0);
		assert.deepEqual(await readdir(fixture.privateStagingRoot), []);
		using database = new DatabaseSync(join(dirname(fixture.outputRoot), 'delivery.sqlite'), { readOnly: true });
		assert.equal(database.prepare('SELECT state FROM delivery_queue WHERE job_id = ?').get(job)?.state, expectedState);
	});
}

void test('delivery shutdown joins reauthorization through scoped partial cleanup and requeue', async context => {
	const fixture = await deliveryClaimFixture(context, 0);
	const job = fixture.jobs[0];
	const claim = await fixture.claim(job);
	assert.ok(claim);
	await sealDelivery(fixture.service, claim.claimId);
	await fixture.service.revokeRoot(fixture.grantId);
	fixture.gateRemovalReceipt();
	const authorization = fixture.service.reauthorizeRoot(fixture.grantId, fixture.outputRoot);
	await fixture.removed;
	let closed = false;
	const closing = fixture.service.close().then(() => { closed = true; });
	try {
		await settle(2);
		assert.equal(closed, false);
	} finally {
		fixture.releaseRemovalReceipt();
		await Promise.allSettled([authorization, closing]);
	}
	await Promise.all([authorization, closing]);
	using database = new DatabaseSync(join(dirname(fixture.outputRoot), 'delivery.sqlite'), { readOnly: true });
	assert.equal(database.prepare('SELECT state FROM delivery_queue WHERE job_id = ?').get(job)?.state, 'queued');
	assert.deepEqual(await readdir(fixture.privateStagingRoot), []);
});

void test('shutdown joins destination revocation cleanup after another job fails to settle', { timeout: 10_000 }, async context => {
	const fixture = await deliveryClaimFixture(context, 0);
	const { service, jobs } = fixture;
	const claim = await fixture.claim(jobs[0]);
	assert.ok(claim);
	fixture.gateAbortReceipt();
	await sealDelivery(service, claim.claimId);
	using database = new DatabaseSync(join(dirname(fixture.outputRoot), 'delivery.sqlite'));
	database.exec(`
		CREATE TRIGGER reject_queued_revocation BEFORE UPDATE OF state ON delivery_queue
		WHEN OLD.state = 'queued' AND NEW.state = 'needs-authorization'
		BEGIN SELECT RAISE(ABORT, 'queue state update failed'); END
	`);
	let revocationFinished = false;
	const revocation = service.revokeRoot(fixture.grantId).then(
		() => null, (error: unknown) => error,
	).finally(() => { revocationFinished = true; });
	await fixture.aborting;
	let closed = false;
	const closing = service.close().then(() => { closed = true; });
	try {
		await settle(2);
		assert.deepEqual({ revocationFinished, closed }, { revocationFinished: false, closed: false });
	} finally {
		fixture.releaseAbortReceipt();
		await Promise.allSettled([revocation, closing]);
	}
	await closing;
	assert.match(String(await revocation), /queue state update failed/u);
	const state = database.prepare('SELECT state FROM delivery_queue WHERE job_id = ?');
	assert.equal(state.get(jobs[0])?.state, 'needs-authorization');
	assert.equal(state.get(jobs[1])?.state, 'queued');
	assert.deepEqual(await readdir(fixture.privateStagingRoot), []);
});

for (const observedBeforeClose of [false, true]) {
	void test(`delivery does not claim another job during shutdown, observation already started=${observedBeforeClose}`, async context => {
		const fixture = await deliveryClaimFixture(context, 1);
		const { service } = fixture;
		const claim = await fixture.claim(fixture.jobs[0]);
		assert.ok(claim);
		await sealDelivery(service, claim.claimId);
		await service.revokeRoot(fixture.grantId);

		const otherRoot = join(dirname(fixture.outputRoot), 'independent-destination');
		await mkdir(otherRoot);
		const otherGrant = await service.authorizeRoot(otherRoot);
		const other = deliveryDescription(otherGrant.grantId);
		const queued = await service.enqueue(other, null, admission(other));
		fixture.gateRemovalReceipt();
		const authorizing = service.reauthorizeRoot(fixture.grantId, fixture.outputRoot);
		await fixture.removed;

		const claimOther = () => service.claimNext(authority(other), queued.jobId);
		let claiming: ReturnType<typeof claimOther> | undefined;
		if (observedBeforeClose) {
			fixture.gateRevalidation();
			claiming = claimOther();
			await fixture.revalidating;
		}
		const closing = service.close();
		try {
			fixture.releaseRevalidation();
			assert.equal(await (claiming ?? claimOther()), null);
		} finally {
			fixture.releaseRemovalReceipt();
			await Promise.allSettled([authorizing, closing]);
		}
		await Promise.all([authorizing, closing]);
		using database = new DatabaseSync(join(dirname(fixture.outputRoot), 'delivery.sqlite'), { readOnly: true });
		const row = database.prepare('SELECT state, attempt, claim_id FROM delivery_queue WHERE job_id = ?').get(queued.jobId);
		assert.deepEqual({ ...row }, { state: 'queued', attempt: 0, claim_id: null });
	});
}

void test('a claim whose destination observation outlives shutdown skips the second saved-project read', async context => {
	const fixture = await deliveryClaimFixture(context, 1);
	const jobId = fixture.jobs[0];
	fixture.gateRevalidation();
	const claiming = fixture.claim(jobId);
	try {
		await fixture.revalidating;
		fixture.gateProjectRead();
		await fixture.service.close();
		fixture.releaseRevalidation();
		const observed = await Promise.race([
			claiming, fixture.readingProject.then(() => 'saved project read after shutdown'),
		]);
		assert.equal(observed, null);
	} finally {
		fixture.releaseRevalidation();
		fixture.releaseProjectRead();
		await Promise.allSettled([claiming]);
	}
	using database = new DatabaseSync(join(dirname(fixture.outputRoot), 'delivery.sqlite'), { readOnly: true });
	const row = database.prepare('SELECT state, attempt, claim_id FROM delivery_queue WHERE job_id = ?').get(jobId);
	assert.deepEqual({ ...row }, { state: 'queued', attempt: 0, claim_id: null });
});

for (const operation of ['authorize', 'enqueue'] as const) {
	void test(`delivery shutdown stops ${operation} while an older reauthorization settles`, { timeout: 10_000 }, async context => {
		const fixture = await deliveryClaimFixture(context, 1);
		const { service } = fixture;
		const active = await fixture.claim(fixture.jobs[0]);
		assert.ok(active);
		await sealDelivery(service, active.claimId);
		await service.revokeRoot(fixture.grantId);
		const otherRoot = join(dirname(fixture.outputRoot), 'independent-destination');
		await mkdir(otherRoot);
		const otherGrant = await service.authorizeRoot(otherRoot);
		const other = deliveryDescription(otherGrant.grantId);
		fixture.gateRemovalReceipt();
		const authorizing = service.reauthorizeRoot(fixture.grantId, fixture.outputRoot);
		await fixture.removed;

		const admit = () => operation === 'authorize'
			? service.authorizeRoot(otherRoot) : service.enqueue(other, null, admission(other));
		if (operation === 'authorize') fixture.gateRevalidation();
		else fixture.gateProjectRead();
		const pending = admit();
		let closing: Promise<void> | undefined;
		try {
			const observed = operation === 'authorize' ? fixture.revalidating : fixture.readingProject;
			await Promise.race([observed, pending.then(() => assert.fail('Delivery admission did not pause after observation.'))]);
			closing = service.close();
			fixture.releaseRevalidation();
			fixture.releaseProjectRead();
			await assert.rejects(pending, /delivery service is closing/u);
			await assert.rejects(admit(), /delivery service is closing/u);
		} finally {
			fixture.releaseRevalidation();
			fixture.releaseProjectRead();
			fixture.releaseRemovalReceipt();
			await Promise.allSettled([pending, authorizing, closing]);
		}
		await Promise.all([authorizing, closing]);
		using database = new DatabaseSync(join(dirname(fixture.outputRoot), 'delivery.sqlite'), { readOnly: true });
		assert.equal(database.prepare('SELECT COUNT(*) AS count FROM delivery_roots').get()?.count, 2);
		assert.equal(database.prepare('SELECT COUNT(*) AS count FROM delivery_queue').get()?.count, fixture.jobs.length);
	});
}

void test('delivery shutdown refuses a new publication while older staging cleanup settles', { timeout: 10_000 }, async context => {
	const fixture = await deliveryClaimFixture(context, 0);
	const { service, outputRoot, privateStagingRoot } = fixture;
	const previous = await fixture.claim(fixture.jobs[0]);
	assert.ok(previous);
	await sealDelivery(service, previous.claimId);
	await service.revokeRoot(fixture.grantId);
	const otherRoot = join(dirname(outputRoot), 'publication-destination');
	await mkdir(otherRoot);
	const otherGrant = await service.authorizeRoot(otherRoot);
	const request = deliveryDescription(otherGrant.grantId);
	const queued = await service.enqueue(request, null, admission(request));
	const claim = await service.claimNext(authority(request), queued.jobId);
	assert.ok(claim);
	await sealDelivery(service, claim.claimId);
	fixture.gateRemovalReceipt();
	const authorizing = service.reauthorizeRoot(fixture.grantId, outputRoot);
	await fixture.removed;
	const closing = service.close();
	try {
		await assert.rejects(completeDelivery(service, claim), /delivery service is closing/u);
		assert.deepEqual(await readdir(otherRoot), []);
	} finally {
		fixture.releaseRemovalReceipt();
		await Promise.allSettled([authorizing, closing]);
	}
	await Promise.all([authorizing, closing]);
	using database = new DatabaseSync(join(dirname(outputRoot), 'delivery.sqlite'), { readOnly: true });
	const row = database.prepare('SELECT state, attempt, claim_id, result_json FROM delivery_queue WHERE job_id = ?').get(queued.jobId);
	assert.deepEqual({ ...row }, { state: 'queued', attempt: 1, claim_id: null, result_json: null });
	assert.equal(database.prepare('SELECT 1 FROM delivery_publication_journal WHERE job_id = ?').get(queued.jobId), undefined);
	assert.deepEqual(await readdir(otherRoot), []);
	assert.deepEqual(await readdir(privateStagingRoot), []);
});

for (const operation of ['write', 'patch'] as const) {
	void test(`cancelling a delivery rejects a late native ${operation} receipt`, { timeout: 10_000 }, async context => {
		const root = await allocateTestTempDirectory('soundscaper-stage-late-receipt-');
		const output = join(root, 'outputs');
		const staging = join(root, 'private');
		await mkdir(output);
		const filesystem = createSoundscaperDeliveryFilesystemFixture(staging);
		const entered = deferred<void>();
		const release = deferred<void>();
		const service = await SoundscaperDeliveryService.start({
			databasePath: join(root, 'queue.sqlite'), readProjectIdentity: () => PROJECT,
			filesystem: {
				...filesystem,
				async open(request) {
					const stage = await filesystem.open(request);
					const apply = stage[operation].bind(stage);
					context.mock.method(stage, operation, async (offset: number, bytes: Uint8Array) => {
						const accepted = await apply(offset, bytes);
						entered.resolve();
						await release.promise;
						return accepted;
					});
					return stage;
				},
			},
		});
		context.after(async () => {
			release.resolve();
			try { await service.close(); } finally { await rm(root, { force: true, recursive: true }); }
		});
		const { grantId } = await service.authorizeRoot(output);
		const description = deliveryDescription(grantId);
		const job = await service.enqueue(description, null, admission(description));
		const claim = await service.claimNext(authority(description), job.jobId);
		assert.ok(claim);
		const { writeId } = await service.beginWrite({
			claimId: claim.claimId, fileName: 'master.wav', size: 36, finalPrefixByteLength: operation === 'patch' ? 32 : 0,
		});
		if (operation === 'patch') await service.writeChunk({ writeId, offset: 0, bytes: new Uint8Array(36) });
		const writing = operation === 'patch'
			? service.patchFinalPrefix({ writeId, bytes: new Uint8Array(32).fill(0x5c) })
			: service.writeChunk({ writeId, offset: 0, bytes: new Uint8Array(36) });
		try {
			await Promise.race([entered.promise, writing.then(() => assert.fail('The receipt did not wait for cancellation.'))]);
			await service.cancel(job.jobId);
		} finally {
			release.resolve();
			await Promise.allSettled([writing]);
		}
		await assert.rejects(writing, /delivery write is closed/u);
		assert.equal(service.list({ currentProjectIdentity: PROJECT }).entries[0]?.state, 'cancelled');
		assert.deepEqual(await readdir(output), []);
		assert.deepEqual(await readdir(staging), []);
	});
}

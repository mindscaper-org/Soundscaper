/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { SoundscaperDeliveryService } from '../desktop/soundscaper-delivery-service.ts';
import { deferred, settle } from './helpers/async-test-control.ts';
import { PROJECT } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { admission, authority, deliveryClaimFixture, deliveryDescription, sealDelivery } from './helpers/soundscaper-delivery-claim-fixture.ts';
import { createSoundscaperDeliveryFilesystemFixture } from './helpers/soundscaper-delivery-filesystem-fixture.ts';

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
	void test(`delivery does not claim another job during shutdown, observation already started=${String(observedBeforeClose)}`, async context => {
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

for (const operation of ['write', 'patch'] as const) {
	void test(`cancelling a delivery rejects a late native ${operation} receipt`, { timeout: 10_000 }, async context => {
		const root = await mkdtemp(join(tmpdir(), 'soundscaper-stage-late-receipt-'));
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

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { settle } from './helpers/async-test-control.ts';
import { deliveryClaimFixture, sealDelivery } from './helpers/soundscaper-delivery-claim-fixture.ts';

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

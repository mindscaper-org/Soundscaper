/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import test from 'node:test';
import { settle } from './helpers/async-test-control.ts';
import { deliveryClaimFixture } from './helpers/soundscaper-delivery-claim-fixture.ts';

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

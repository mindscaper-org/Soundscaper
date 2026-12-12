/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
	acquireSoundscaperDeliveryWriterLease,
	releaseSoundscaperDeliveryWriterLease,
} from '../desktop/soundscaper-delivery-database.ts';
import {
	completeDelivery,
	deliveryClaimFixture,
	sealDelivery,
} from './helpers/soundscaper-delivery-claim-fixture.ts';

test('a failed staging receipt rolls back the owned delivery file and allows an exact retry', async context => {
	const fixture = await deliveryClaimFixture(context, 0);
	const claim = await fixture.claim(fixture.jobs[0]);
	assert.ok(claim);
	using database = new DatabaseSync(join(dirname(fixture.outputRoot), 'delivery.sqlite'));
	const stored = database.prepare('SELECT staging_name, staging_recovery_token FROM delivery_queue WHERE job_id = ?');
	database.exec(`
		CREATE TRIGGER refuse_staging_receipt BEFORE UPDATE OF staging_recovery_token ON delivery_queue
		WHEN NEW.staging_recovery_token IS NOT NULL
		BEGIN SELECT RAISE(FAIL, 'test staging receipt persistence failure'); END;
	`);
	fixture.gateStageReceipt();
	const writing = fixture.service.beginWrite({ claimId: claim.claimId, fileName: 'preflight.wav', size: 4 });
	const refused = assert.rejects(writing, /test staging receipt persistence failure/u);
	try {
		await Promise.race([fixture.stageReady, writing]);
		const prepared = stored.get(claim.jobId);
		assert.equal(typeof prepared?.staging_name, 'string');
		assert.equal(prepared?.staging_recovery_token, null);
		assert.deepEqual(await readdir(fixture.privateStagingRoot), [`${String(prepared?.staging_name)}.stage`]);
	} finally {
		fixture.releaseStageReceipt();
		await refused;
		database.exec('DROP TRIGGER refuse_staging_receipt');
	}
	assert.equal(stored.get(claim.jobId)?.staging_name, null);
	assert.deepEqual(await readdir(fixture.privateStagingRoot), []);
	assert.deepEqual(await readdir(fixture.outputRoot), []);
	await sealDelivery(fixture.service, claim.claimId);
	assert.equal((await completeDelivery(fixture.service, claim)).state, 'completed');
	assert.deepEqual(await readFile(join(fixture.outputRoot, 'preflight.wav')), Buffer.from([1, 2, 3, 4]));
	assert.deepEqual(await readdir(fixture.privateStagingRoot), []);
});

test('a superseded writer cannot erase its prepared delivery record or native stage', async context => {
	const fixture = await deliveryClaimFixture(context, 0);
	const claim = await fixture.claim(fixture.jobs[0]);
	assert.ok(claim);
	using database = new DatabaseSync(join(dirname(fixture.outputRoot), 'delivery.sqlite'));
	const stored = database.prepare('SELECT staging_name, staging_recovery_token FROM delivery_queue WHERE job_id = ?');
	fixture.gateStageReceipt();
	const writing = fixture.service.beginWrite({ claimId: claim.claimId, fileName: 'preflight.wav', size: 4 });
	const refused = assert.rejects(writing, /writer lease was taken over and is fenced/u);
	try {
		await Promise.race([fixture.stageReady, writing]);
		const prepared = stored.get(claim.jobId);
		assert.equal(typeof prepared?.staging_name, 'string');
		assert.equal(prepared?.staging_recovery_token, null);
		const stages = await readdir(fixture.privateStagingRoot);
		assert.equal(stages.length, 1);
		const lease = database.prepare('SELECT expires_at_ms FROM delivery_writer_lease WHERE singleton = 1').get();
		assert.equal(typeof lease?.expires_at_ms, 'number');
		const replacement = acquireSoundscaperDeliveryWriterLease(database, {
			leaseId: 'staging-receipt-replacement', instanceId: 'replacement', processId: process.pid,
			nowMs: Number(lease?.expires_at_ms) + 1,
		});
		try {
			fixture.releaseStageReceipt();
			await refused;
			assert.deepEqual(stored.get(claim.jobId), prepared);
			assert.deepEqual(await readdir(fixture.privateStagingRoot), stages);
			assert.deepEqual(await readdir(fixture.outputRoot), []);
		} finally { assert.equal(releaseSoundscaperDeliveryWriterLease(database, replacement), true); }
	} finally {
		fixture.releaseStageReceipt();
		await refused;
	}
});

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync, StatementSync, type SQLInputValue } from 'node:sqlite';
import test from 'node:test';

import type { DeliveryReport } from '../src/common/editor/delivery-report.ts';
import { createSoundscaperDeliveryDescriptionV1 } from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import { createSoundscaperPersistentAudioDeliveryPlanV1 } from '../src/common/editor/soundscaper-persistent-delivery-plan-v1.ts';
import { settle } from './helpers/async-test-control.ts';
import { PROJECT, result } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { admission, authority, deliveryClaimFixture, deliveryDescription, sealDelivery } from './helpers/soundscaper-delivery-claim-fixture.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

test('revoking a native destination reads only jobs it can still change', async context => {
	const { service, jobs, claim, grantId, outputRoot, privateStagingRoot } = await deliveryClaimFixture(context, 0);
	const heavy = createSoundscaperDeliveryDescriptionV1({
		label: 'Programme master', projectIdentity: PROJECT, destinationGrantId: grantId,
		plan: createSoundscaperPersistentAudioDeliveryPlanV1({
			settings: { format: 'wav', programmeNotes: '音形'.repeat(8_192) },
			exportPlan: { format: 'wav', sampleRate: 48_000, range: 'project' },
		}),
	});
	const current = authority(heavy);
	const report = {
		...result(heavy).report,
		items: createFixtureArray(128, (index) => ({
			code: 'converted-source', severity: 'info' as const, disposition: 'converted' as const,
			scope: { index }, data: { notes: 'Dialogue was resampled to the delivery clock before rendering the final programme.' },
		})),
		counts: { preserved: 0, converted: 128, missing: 0, omitted: 0 },
	} satisfies DeliveryReport;
	const enqueue = () => service.enqueue(heavy, null, admission(heavy));
	const completed: { fileName: string; bytes: Uint8Array; jobId: string }[] = [];
	for (let index = 0; index < 3; index += 1) {
		const job = await enqueue();
		const winner = await service.claimNext(current, job.jobId);
		assert.ok(winner);
		const fileName = `master-${String(index)}.wav`;
		const bytes = Uint8Array.of(index, 2, 3, 4);
		const stage = await service.beginWrite({ claimId: winner.claimId, fileName, size: bytes.length });
		await service.writeChunk({ writeId: stage.writeId, offset: 0, bytes });
		await service.finishWrite(stage.writeId);
		const delivered = await service.complete({ claimId: winner.claimId, report,
			currentAuthority: current, revalidateAuthority: () => current });
		assert.equal(delivered.state, 'completed');
		completed.push({ fileName, bytes, jobId: job.jobId });
	}
	const failed = await enqueue();
	const failing = await service.claimNext(current, failed.jobId);
	assert.ok(failing);
	await service.fail(failing.claimId, 'encode-failed', report);
	const cancelled = await enqueue();
	await service.cancel(cancelled.jobId);
	const stale = await enqueue();
	assert.equal(await service.claimNext({ ...current, planFingerprint: '0'.repeat(64) }, stale.jobId), null);
	const affected = [...jobs];
	for (let index = 0; index < 16; index += 1) affected.push((await enqueue()).jobId);
	const unrelatedOutput = join(dirname(outputRoot), 'independent-destination');
	await mkdir(unrelatedOutput);
	const unrelatedGrant = await service.authorizeRoot(unrelatedOutput);
	const unrelatedDescription = deliveryDescription(unrelatedGrant.grantId);
	const unrelated = await service.enqueue(unrelatedDescription, null, admission(unrelatedDescription));
	const running = await claim(jobs[0]);
	assert.ok(running);
	await sealDelivery(service, running.claimId);
	assert.equal((await readdir(privateStagingRoot)).length, 1);
	const terminalIds = new Set([...completed.map(({ jobId }) => jobId), failed.jobId, cancelled.jobId, stale.jobId]);
	const view = () => service.list({ currentProjectIdentity: PROJECT }).entries;
	const terminalBefore = view().filter(row => terminalIds.has(row.jobId));
	assert.deepEqual(terminalBefore.map(row => row.state), ['completed', 'completed', 'completed', 'failed', 'cancelled', 'stale']);

	const selected: unknown[] = [];
	let terminalBytes = 0;
	let selectedPayloadBytes = 0;
	let attemptChecks = 0;
	let attemptPlanBytes = 0;
	const get = StatementSync.prototype.get;
	const attempts = context.mock.method(StatementSync.prototype, 'get', function (this: StatementSync, ...args: Parameters<typeof get>) {
		const row = get.call(this, ...args);
		if (this.sourceSQL.includes('FROM delivery_queue WHERE job_id = ?')) {
			attemptChecks++;
			if (typeof row?.description_json === 'string') attemptPlanBytes += Buffer.byteLength(row.description_json);
		}
		return row;
	});
	const all: (this: StatementSync, ...args: SQLInputValue[]) => ReturnType<StatementSync['all']> = StatementSync.prototype.all;
	const selection = context.mock.method(StatementSync.prototype, 'all', function (this: StatementSync, ...args: SQLInputValue[]) {
		const rows = all.call(this, ...args);
		if (this.sourceSQL.includes('FROM delivery_queue WHERE destination_grant_id = ?')) {
			for (const row of rows) {
				selected.push(row.job_id);
				for (const data of [row.description_json, row.result_json, row.report_json, row.batch_member_json]) {
					if (typeof data !== 'string') continue;
					const bytes = Buffer.byteLength(data);
					selectedPayloadBytes += bytes;
					if (typeof row.job_id === 'string' && terminalIds.has(row.job_id)) terminalBytes += bytes;
				}
			}
		}
		return rows;
	});
	try {
		assert.equal(await service.revokeRoot(grantId), true);
		assert.equal(await service.revokeRoot(grantId), false);
	} finally { selection.mock.restore(); attempts.mock.restore(); }
	context.diagnostic(`Queue payload bytes returned during revocation: ${String(selectedPayloadBytes)}`);
	assert.equal(terminalBytes, 0);
	assert.equal(selectedPayloadBytes, 0);
	assert.deepEqual(new Set(selected), new Set(affected));
	assert.equal(selected.length, affected.length);
	assert.deepEqual({ attemptChecks, attemptPlanBytes }, { attemptChecks: affected.length, attemptPlanBytes: 0 });
	const after = view();
	assert.deepEqual(after.filter(row => terminalIds.has(row.jobId)), terminalBefore);
	for (const jobId of affected) assert.equal(after.find(row => row.jobId === jobId)?.state, 'needs-authorization');
	assert.equal(after.find(row => row.jobId === unrelated.jobId)?.state, 'queued');
	assert.deepEqual(await readdir(privateStagingRoot), []);
	for (const { fileName, bytes } of completed) {
		assert.deepEqual(new Uint8Array(await readFile(join(outputRoot, fileName))), bytes);
	}
	assert.deepEqual(await service.reauthorizeRoot(grantId, outputRoot), { grantId });
	const reauthorized = view();
	for (const jobId of affected) assert.equal(reauthorized.find(row => row.jobId === jobId)?.state, 'queued');
	assert.deepEqual(reauthorized.filter(row => terminalIds.has(row.jobId)), terminalBefore);
});

test('revoking the same destination again finishes an earlier interrupted queue update', async context => {
	const { service, jobs, grantId, outputRoot } = await deliveryClaimFixture(context, 0);
	using database = new DatabaseSync(join(dirname(outputRoot), 'delivery.sqlite'));
	database.exec(`
		CREATE TRIGGER interrupted_revocation BEFORE UPDATE OF state ON delivery_queue
		WHEN OLD.state = 'queued' AND NEW.state = 'needs-authorization' AND OLD.position = 1
		BEGIN SELECT RAISE(ABORT, 'queue state update failed'); END
	`);
	await assert.rejects(service.revokeRoot(grantId), /queue state update failed/u);
	const states = () => service.list({ currentProjectIdentity: PROJECT }).entries.map(({ jobId, state }) => [jobId, state]);
	assert.deepEqual(states(), [[jobs[0], 'needs-authorization'], [jobs[1], 'queued']]);
	database.exec('DROP TRIGGER interrupted_revocation');
	assert.equal(await service.revokeRoot(grantId), false);
	assert.deepEqual(states(), jobs.map(jobId => [jobId, 'needs-authorization']));
	const events = service.events();
	assert.equal(events.events.filter(({ type }) => type === 'root-revoked').length, 1);
	assert.equal(events.events.filter(({ state }) => state === 'needs-authorization').length, 2);
	assert.equal(await service.revokeRoot(grantId), false);
	assert.deepEqual(service.events(), events);
});

test('concurrent revocations of the same authorization share its cleanup', { timeout: 10_000 }, async context => {
	const fixture = await deliveryClaimFixture(context, 0);
	const { service, jobs, grantId } = fixture;
	const claim = await fixture.claim(jobs[0]);
	assert.ok(claim);
	fixture.gateAbortReceipt();
	await sealDelivery(service, claim.claimId);
	const first = service.revokeRoot(grantId);
	await fixture.aborting;
	let repeatedFinished = false;
	const repeated = service.revokeRoot(grantId).finally(() => { repeatedFinished = true; });
	try {
		await settle(2);
		assert.equal(repeatedFinished, false);
		assert.equal(service.list({ currentProjectIdentity: PROJECT }).entries[0]?.state, 'running');
	} finally {
		fixture.releaseAbortReceipt();
		await Promise.allSettled([first, repeated]);
	}
	assert.deepEqual(await Promise.all([first, repeated]), [true, false]);
	const events = service.events().events;
	assert.equal(events.filter(({ type }) => type === 'root-revoked').length, 1);
	assert.equal(events.filter(({ state }) => state === 'needs-authorization').length, jobs.length);
});

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { acquireSoundscaperDeliveryWriterLease, releaseSoundscaperDeliveryWriterLease } from '../desktop/soundscaper-delivery-database.ts';
import { SoundscaperDeliveryService } from '../desktop/soundscaper-delivery-service.ts';
import { settle } from './helpers/async-test-control.ts';

import {
	admission,
	authority,
	completeDelivery,
	deferred,
	deliveryClaimFixture,
	deliveryDescription,
	sealDelivery,
} from './helpers/soundscaper-delivery-claim-fixture.ts';
import { createSoundscaperDeliveryFilesystemFixture } from './helpers/soundscaper-delivery-filesystem-fixture.ts';

for (const differentJobs of [false, true]) {
	test(differentJobs ? 'concurrent claims for different jobs honor the single active renderer' :
		'concurrent delivery claims cannot replace the first live claim', async (context) => {
		const fixture = await deliveryClaimFixture(context, 2);
		const [first, second] = fixture.jobs;
		fixture.gateRevalidation();
		const claims = differentJobs
			? [fixture.claim(first!), fixture.claim(second!)]
			: [fixture.claim(), fixture.claim()];
		await fixture.revalidating;
		fixture.releaseRevalidation();
		const settled = await Promise.all(claims);
		assert.equal(settled.filter((claim) => claim !== null).length, 1);
		assert.equal(fixture.service.list().entries.filter(({ state }) => state === 'running').length, 1);
	});
}

test('pausing delivery while its destination is being checked prevents a new render', async (context) => {
	const fixture = await deliveryClaimFixture(context, 1);
	fixture.gateRevalidation();
	const claim = fixture.claim(fixture.jobs[0]);
	await fixture.revalidating;
	fixture.service.pause();
	fixture.releaseRevalidation();
	assert.equal(await claim, null);
	assert.equal(fixture.service.list().entries[0]?.attempt, 0);
});

test('an untargeted claim skips independent plans without making them stale', async (context) => {
	const fixture = await deliveryClaimFixture(context, 0);
	const alternative = deliveryDescription(fixture.grantId, 44_100);
	const alternateJob = await fixture.service.enqueue(alternative, null, admission(alternative));
	const claim = await fixture.service.claimNext(authority(alternative));
	assert.equal(claim?.jobId, alternateJob.jobId);
	const states = fixture.service.list({ currentProjectIdentity: alternative.projectIdentity }).entries;
	assert.deepEqual(states.map(({ state }) => state), ['queued', 'queued', 'running']);
});

test('a targeted claim still records a changed plan as stale', async (context) => {
	const fixture = await deliveryClaimFixture(context, 0);
	const alternative = deliveryDescription(fixture.grantId, 44_100);
	assert.equal(await fixture.service.claimNext(authority(alternative), fixture.jobs[0]), null);
	assert.equal(fixture.service.list().entries[0]?.lastFailureCode, 'stale-plan');
});

test('concurrent service closure joins one recovery of the running claim', async (context) => {
	const fixture = await deliveryClaimFixture(context, 1);
	assert.ok(await fixture.claim());
	fixture.gateRevalidation();
	const firstClose = fixture.service.close();
	await fixture.revalidating;
	const secondClose = fixture.service.close();
	fixture.releaseRevalidation();
	await Promise.all([firstClose, secondClose]);
	assert.equal(fixture.revalidationCount(), 1);
});

for (const retirement of ['cancel', 'release', 'close'] as const) {
	test(`delivery waits for a failed writer to close before ${retirement} recovers its staging file`, async context => {
		const fixture = await deliveryClaimFixture(context, 1);
		const job = fixture.jobs[0];
		const claim = await fixture.claim(job);
		assert.ok(claim);
		fixture.gateAbandonment();
		const { writeId } = await fixture.service.beginWrite({ claimId: claim.claimId, fileName: 'master.wav', size: 4 });
		await fixture.service.writeChunk({ writeId, offset: 0, bytes: Uint8Array.of(1, 2) });
		const refused = assert.rejects(fixture.service.writeChunk({ writeId, offset: 0, bytes: Uint8Array.of(3) }), /lost synchronization/u);
		await fixture.abandoning;
		fixture.gateRevalidation();
		const retiring = retirement === 'cancel' ? fixture.service.cancel(job)
			: retirement === 'release' ? fixture.service.releaseClaim(claim.claimId) : fixture.service.close();
		try {
			await settle(2);
			assert.equal(fixture.revalidationCount() + fixture.recoveryRemovalCount(), 0, 'recovery began before the writing session closed');
		} finally {
			fixture.releaseAbandonment();
			fixture.releaseRevalidation();
			await Promise.all([retiring, refused]);
		}
		assert.deepEqual(await readdir(fixture.privateStagingRoot), []);
		if (retirement !== 'close') {
			const rows = fixture.service.list({ currentProjectIdentity: claim.description.projectIdentity }).entries;
			assert.equal(rows[0]?.state, retirement === 'cancel' ? 'cancelled' : 'queued');
		}
	});
}

test('a failed delivery lease release still closes the database connection', async (context) => {
	const fixture = await deliveryClaimFixture(context, 0);
	const prepare = DatabaseSync.prototype.prepare;
	const close = DatabaseSync.prototype.close;
	const releaseFailure = new Error('test delivery lease release failed');
	let connectionsClosed = 0;
	context.mock.method(DatabaseSync.prototype, 'prepare', function (this: DatabaseSync, sql: string) {
		if (sql.includes('UPDATE delivery_writer_lease SET active = 0')) throw releaseFailure;
		return prepare.call(this, sql);
	});
	context.mock.method(DatabaseSync.prototype, 'close', function (this: DatabaseSync) {
		connectionsClosed += 1;
		close.call(this);
	});
	await assert.rejects(fixture.service.close(), (error) => error === releaseFailure);
	assert.equal(connectionsClosed, 1);
});

function captureDeliveryHeartbeat(context: TestContext) {
	const setInterval = globalThis.setInterval;
	const heartbeat: { run?: () => void } = {};
	const observe = context.mock.method(globalThis, 'setInterval', (callback: () => void, delay: number) => {
		heartbeat.run = callback;
		return setInterval(callback, delay);
	});
	return { heartbeat, restore: () => { observe.mock.restore(); } };
}

test('a live delivery heartbeat retries after a transient SQLite write lock', async context => {
	let now = Date.now();
	const { heartbeat, restore } = captureDeliveryHeartbeat(context);
	const fixture = await deliveryClaimFixture(context, 0, () => now).finally(restore);
	const claim = await fixture.claim(fixture.jobs[0]);
	assert.ok(claim && heartbeat.run);
	await sealDelivery(fixture.service, claim.claimId);
	using database = new DatabaseSync(join(dirname(fixture.outputRoot), 'delivery.sqlite'));
	const leaseRow = database.prepare('SELECT lease_id, fencing_token, expires_at_ms FROM delivery_writer_lease WHERE singleton = 1');
	const original = leaseRow.get();
	assert.ok(original && typeof original.expires_at_ms === 'number');
	now += 1_000;
	database.exec('BEGIN IMMEDIATE');
	try { heartbeat.run(); } finally { database.exec('ROLLBACK'); }
	assert.deepEqual(leaseRow.get(), original);
	fixture.service.updateProgress(claim.claimId, 0.25);
	heartbeat.run();
	assert.deepEqual({ ...leaseRow.get() }, { ...original, expires_at_ms: original.expires_at_ms + 1_000 });
	assert.equal((await completeDelivery(fixture.service, claim)).state, 'completed');
	assert.deepEqual(await readFile(join(fixture.outputRoot, 'preflight.wav')), Buffer.from([1, 2, 3, 4]));
});

for (const replaced of [false, true]) test(replaced
	? 'a fenced delivery close preserves a replacement writer lease and its recovery stage'
	: 'a fenced delivery close releases its still-owned lease for immediate recovery', async context => {
	let now = Date.now();
	const { heartbeat, restore } = captureDeliveryHeartbeat(context);
	const fixture = await deliveryClaimFixture(context, 0, () => now).finally(restore);
	const claim = await fixture.claim(fixture.jobs[0]);
	assert.ok(claim);
	await sealDelivery(fixture.service, claim.claimId);
	const staged = await readdir(fixture.privateStagingRoot);
	assert.equal(staged.length, 1);
	const databasePath = join(dirname(fixture.outputRoot), 'delivery.sqlite');
	using database = new DatabaseSync(databasePath);
	const leaseRow = database.prepare('SELECT active, lease_id, fencing_token, expires_at_ms FROM delivery_writer_lease WHERE singleton = 1');
	const original = leaseRow.get();
	assert.ok(original && typeof original.expires_at_ms === 'number');
	const expiresAt = original.expires_at_ms;
	assert.equal(original.active, 1);
	assert.ok(heartbeat.run);
	now = expiresAt;
	database.exec('BEGIN IMMEDIATE');
	try { heartbeat.run(); } finally { database.exec('ROLLBACK'); }
	assert.throws(() => fixture.service.updateProgress(claim.claimId, 0.25), /writer is fenced/u);
	assert.deepEqual(leaseRow.get(), original);
	const replacement = replaced ? acquireSoundscaperDeliveryWriterLease(database, {
		leaseId: 'delivery-successor-lease', instanceId: 'delivery-successor', processId: 2, nowMs: expiresAt + 1,
	}) : null;
	const expectedReplacement = leaseRow.get();
	await fixture.service.close();
	assert.deepEqual(await readdir(fixture.privateStagingRoot), staged);
	const retired = leaseRow.get();
	if (replacement) {
		assert.deepEqual(retired, expectedReplacement);
		assert.equal(releaseSoundscaperDeliveryWriterLease(database, replacement), true);
	}
	const current = authority(claim.description);
	const successor = await SoundscaperDeliveryService.start({
		databasePath, instanceId: 'delivery-reopened', now: () => replaced ? expiresAt + 2 : expiresAt - 1,
		filesystem: createSoundscaperDeliveryFilesystemFixture(fixture.privateStagingRoot),
		readProjectIdentity: (id) => id === current.projectIdentity.projectId ? current.projectIdentity : null,
	});
	try {
		if (!replaced) assert.equal(retired?.active, 0);
		assert.deepEqual(await readdir(fixture.privateStagingRoot), []);
		assert.equal(successor.list({ currentProjectIdentity: current.projectIdentity }).entries[0]?.state, 'queued');
		const retry = await successor.claimNext(current, claim.jobId);
		assert.ok(retry);
		await sealDelivery(successor, retry.claimId);
		assert.equal((await completeDelivery(successor, retry)).state, 'completed');
		assert.deepEqual(await readFile(join(fixture.outputRoot, 'preflight.wav')), Buffer.from([1, 2, 3, 4]));
	} finally { await successor.close(); }
});

test('a removed destination cannot return a cancelled job to the authorization queue', async (context) => {
	const fixture = await deliveryClaimFixture(context, 1);
	const job = fixture.jobs[0]!;
	fixture.gateRevalidation();
	const claim = fixture.claim(job);
	await fixture.revalidating;
	await fixture.removeDestination();
	await fixture.service.cancel(job);
	fixture.releaseRevalidation();
	assert.equal(await claim, null);
	assert.equal(fixture.service.list().entries[0]?.state, 'cancelled');
});

test('one claim admits only one write while its destination is being checked', async (context) => {
	const fixture = await deliveryClaimFixture(context, 2);
	const claim = await fixture.claim(fixture.jobs[0]);
	assert.ok(claim);
	fixture.gateRevalidation();
	const writes = [
		fixture.service.beginWrite({ claimId: claim.claimId, fileName: 'first.wav', size: 4 }),
		fixture.service.beginWrite({ claimId: claim.claimId, fileName: 'second.wav', size: 4 }),
	];
	await fixture.revalidating;
	fixture.releaseRevalidation();
	const outcomes = await Promise.allSettled(writes);
	assert.deepEqual(outcomes.map(({ status }) => status).sort(), ['fulfilled', 'rejected']);
	assert.equal(fixture.service.events().events.filter(({ type }) => type === 'write-prepared').length, 1);
	for (const outcome of outcomes) {
		if (outcome.status === 'fulfilled') {
			const observations = fixture.revalidationCount();
			await assert.rejects(fixture.service.beginWrite({ claimId: claim.claimId, fileName: 'duplicate.wav', size: 4 }), /already owns a staging file/u);
			assert.equal(fixture.revalidationCount(), observations, 'an already staged claim must refuse a duplicate before checking its destination');
			await fixture.service.abortWrite(outcome.value.writeId);
		} else assert.match(String(outcome.reason), /already owns a staging file/u);
	}
});

test('a write whose claim is cancelled during destination observation leaves no staging record', async (context) => {
	const fixture = await deliveryClaimFixture(context, 1);
	const job = fixture.jobs[0]!;
	const claim = await fixture.claim(job);
	assert.ok(claim);
	fixture.gateRevalidation();
	const write = fixture.service.beginWrite({ claimId: claim.claimId, fileName: 'master.wav', size: 4 });
	await fixture.revalidating;
	await fixture.service.cancel(job);
	fixture.releaseRevalidation();
	await assert.rejects(write, /claim is stale or unknown/u);
	assert.equal(fixture.service.list().entries[0]?.state, 'cancelled');
	assert.equal(fixture.service.events().events.some(({ type }) => type === 'write-prepared'), false);
});

for (const retirement of ['cancel', 'release', 'revoke', 'close'] as const) {
	test(`delivery can ${retirement} while the native stage is returning its receipt`, async (context) => {
		const fixture = await deliveryClaimFixture(context, 0);
		const job = fixture.jobs[0]!;
		const claim = await fixture.claim(job);
		assert.ok(claim);
		fixture.gateStageReceipt();
		const writing = fixture.service.beginWrite({ claimId: claim.claimId, fileName: 'late-stage.wav', size: 4 });
		const refused = assert.rejects(writing, /retired while opening/u);
		await fixture.stageReady;
		assert.equal((await readdir(fixture.privateStagingRoot)).length, 1);
		const retiring = retirement === 'cancel' ? fixture.service.cancel(job)
			: retirement === 'release' ? fixture.service.releaseClaim(claim.claimId)
				: retirement === 'revoke' ? fixture.service.revokeRoot(fixture.grantId) : fixture.service.close();
		let settled = false;
		void retiring.then(() => { settled = true; }, () => { settled = true; });
		await new Promise<void>(resolve => { setImmediate(resolve); });
		fixture.releaseStageReceipt();
		assert.equal(settled, false);
		await Promise.all([retiring, refused]);
		if (retirement !== 'close') {
			const expected = retirement === 'cancel' ? 'cancelled' : retirement === 'release' ? 'queued' : 'needs-authorization';
			assert.equal(fixture.service.list({ currentProjectIdentity: claim.description.projectIdentity }).entries[0]?.state, expected);
		}
		assert.deepEqual(await readdir(fixture.privateStagingRoot), []);
	});
}

for (const release of [false, true]) {
	test(release ? 'a retired completion cannot fail the replacement claim' : 'a cancelled preflight cannot start publication', async (context) => {
		const fixture = await deliveryClaimFixture(context, 0);
		const job = fixture.jobs[0]!;
		const claim = await fixture.claim(job);
		assert.ok(claim);
		await sealDelivery(fixture.service, claim.claimId);
		fixture.gateProjectRead();
		const completion = completeDelivery(fixture.service, claim);
		const refused = assert.rejects(completion, /claim changed before publication/u);
		await fixture.readingProject;
		let replacementId: string | null = null;
		if (release) {
			await fixture.service.releaseClaim(claim.claimId);
			const replacement = await fixture.claim(job);
			assert.ok(replacement);
			assert.notEqual(replacement.claimId, claim.claimId);
			replacementId = replacement.claimId;
		} else await fixture.service.cancel(job);
		fixture.releaseProjectRead();
		await refused;
		assert.equal(fixture.service.list().entries[0]?.state, release ? 'running' : 'cancelled');
		assert.equal(fixture.service.events().events.some(({ type }) => type === 'publication-prepared'), false);
		assert.deepEqual(await readdir(fixture.outputRoot), []);
		if (replacementId) fixture.service.updateProgress(replacementId, 0.5);
	});
}

for (const release of [false, true]) {
	test(release ? 'retiring a prepared publication cannot fail or detach a replacement stage' :
		'cancelling while prepared publication awaits authority preserves cancellation', async context => {
		const fixture = await deliveryClaimFixture(context, 0);
		const job = fixture.jobs[0]!;
		const claim = await fixture.claim(job);
		assert.ok(claim);
		await sealDelivery(fixture.service, claim.claimId);
		const authorizing = deferred<void>();
		const authorize = deferred<void>();
		const completion = completeDelivery(fixture.service, claim, async () => {
			authorizing.resolve();
			await authorize.promise;
			return authority(claim.description);
		});
		const refused = assert.rejects(completion);
		await authorizing.promise;
		let replacement: Awaited<ReturnType<typeof fixture.claim>> = null;
		try {
			assert.equal(fixture.service.events().events.some(({ type }) => type === 'publication-prepared'), true);
			if (release) {
				await fixture.service.releaseClaim(claim.claimId);
				replacement = await fixture.claim(job);
				assert.ok(replacement);
				await sealDelivery(fixture.service, replacement.claimId);
			} else await fixture.service.cancel(job);
		} finally { authorize.resolve(); }
		await refused;
		assert.equal(fixture.service.list().entries[0]?.state, release ? 'running' : 'cancelled');
		assert.deepEqual(await readdir(fixture.outputRoot), []);
		if (replacement) assert.equal((await completeDelivery(fixture.service, replacement)).state, 'completed');
		else assert.deepEqual(await readdir(fixture.privateStagingRoot), []);
	});
}

test('cancellation joins an authenticated native publication already dispatched', async context => {
	const fixture = await deliveryClaimFixture(context, 0);
	const job = fixture.jobs[0]!;
	const claim = await fixture.claim(job);
	assert.ok(claim);
	fixture.gatePublishedReceipt();
	await sealDelivery(fixture.service, claim.claimId);
	const completion = completeDelivery(fixture.service, claim);
	await fixture.published;
	const cancellation = fixture.service.cancel(job);
	let cancelledEarly = false;
	void cancellation.then(() => { cancelledEarly = true; }, () => { cancelledEarly = true; });
	let settledBeforeReceipt: boolean;
	try {
		await new Promise<void>(resolve => { setImmediate(resolve); });
		assert.deepEqual(await readdir(fixture.outputRoot), ['preflight.wav']);
		settledBeforeReceipt = cancelledEarly;
	} finally { fixture.releasePublishedReceipt(); }
	const [completed] = await Promise.all([completion, cancellation]);
	assert.equal(settledBeforeReceipt, false);
	assert.equal(completed.state, 'completed');
	assert.equal(fixture.service.events().events.some(({ state }) => state === 'cancelled'), false);
});

test('a current delivery still reports a genuine publication conflict', async context => {
	const fixture = await deliveryClaimFixture(context, 0);
	const claim = await fixture.claim(fixture.jobs[0]);
	assert.ok(claim);
	await sealDelivery(fixture.service, claim.claimId);
	const destination = join(fixture.outputRoot, 'preflight.wav');
	const foreign = Uint8Array.of(9, 8, 7, 6);
	await writeFile(destination, foreign);
	await assert.rejects(completeDelivery(fixture.service, claim), /already exists|replace/u);
	const settled = fixture.service.list().entries[0];
	assert.equal(settled?.state, 'failed');
	assert.equal(settled.lastFailureCode, 'publication-conflict');
	assert.deepEqual([...await readFile(destination)], [...foreign]);
});

test('a late native abort reply cannot retire a replacement claim', async context => {
	const fixture = await deliveryClaimFixture(context, 0);
	const job = fixture.jobs[0];
	const first = await fixture.claim(job);
	assert.ok(first);
	fixture.gateAbortReceipt();
	await sealDelivery(fixture.service, first.claimId);
	const release = fixture.service.releaseClaim(first.claimId);
	await fixture.aborting;
	let replacement: Awaited<ReturnType<SoundscaperDeliveryService['claimNext']>>;
	try {
		await fixture.service.releaseClaim(first.claimId);
		replacement = await fixture.claim(job);
		assert.ok(replacement);
		await sealDelivery(fixture.service, replacement.claimId);
	} finally { fixture.releaseAbortReceipt(); }
	await release;
	assert.equal(fixture.service.list({ currentProjectIdentity: first.description.projectIdentity }).entries[0]?.state, 'running');
	assert.equal((await completeDelivery(fixture.service, replacement)).state, 'completed');
	assert.deepEqual([...await readFile(join(fixture.outputRoot, 'preflight.wav'))], [1, 2, 3, 4]);
});

test('enqueue rechecks a destination revoked while reading the saved project', async (context) => {
	const fixture = await deliveryClaimFixture(context, 0);
	fixture.gateProjectRead();
	const enqueued = fixture.enqueue();
	await fixture.readingProject;
	await fixture.service.revokeRoot(fixture.grantId);
	fixture.releaseProjectRead();
	await assert.rejects(enqueued, /needs authorization/u);
	assert.equal(fixture.service.list().entries.length, 2);
});

test('moving an adjacent delivery only writes the two changed rows', async context => {
	const fixture = await deliveryClaimFixture(context, 0);
	for (let index = 0; index < 128; index += 1) await fixture.enqueue();
	const original = fixture.service.list().entries.map(entry => entry.jobId);
	const prepare = DatabaseSync.prototype.prepare;
	let changedRows = 0;
	context.mock.method(DatabaseSync.prototype, 'prepare', function (this: DatabaseSync, sql: string) {
		const statement = prepare.call(this, sql);
		if (sql.includes('UPDATE delivery_queue SET position')) {
			const run = statement.run.bind(statement);
			context.mock.method(statement, 'run', (...parameters: Parameters<typeof run>) => {
				const result = run(...parameters);
				changedRows += Number(result.changes);
				return result;
			});
		}
		return statement;
	});
	fixture.service.reorder(original[0]!, 1);
	assert.deepEqual(fixture.service.list().entries.map(entry => entry.jobId), [original[1], original[0], ...original.slice(2)]);
	assert.equal(changedRows, 2);
	fixture.service.reorder(original[0]!, 1);
	assert.equal(changedRows, 2);
	assert.deepEqual(fixture.service.events({ limit: 500 }).events
		.filter(event => event.type === 'reordered').map(event => event.jobId), [original[0], original[0]]);
});

test('a late native seal receipt cannot be attached to a replacement stage', async context => {
	const fixture = await deliveryClaimFixture(context, 0);
	const job = fixture.jobs[0];
	const first = await fixture.claim(job);
	assert.ok(first);
	fixture.gateSealReceipt();
	const original = await fixture.service.beginWrite({ claimId: first.claimId, fileName: 'aborted.wav', size: 4 });
	await fixture.service.writeChunk({ writeId: original.writeId, offset: 0, bytes: Uint8Array.of(4, 3, 2, 1) });
	const finishing = fixture.service.finishWrite(original.writeId);
	await fixture.sealed;
	let replacement: Awaited<ReturnType<SoundscaperDeliveryService['beginWrite']>>;
	try {
		await fixture.service.abortWrite(original.writeId);
		replacement = await fixture.service.beginWrite({ claimId: first.claimId, fileName: 'preflight.wav', size: 4 });
		await fixture.service.writeChunk({ writeId: replacement.writeId, offset: 0, bytes: Uint8Array.of(1, 2, 3, 4) });
	} finally { fixture.releaseSealReceipt(); }
	await assert.rejects(finishing, /stale|retired|closed/u);
	await fixture.service.finishWrite(replacement.writeId);
	assert.equal((await completeDelivery(fixture.service, first)).state, 'completed');
});

test('a replacement stage starts after the preceding explicit abort settles', async context => {
	const fixture = await deliveryClaimFixture(context, 0);
	const job = fixture.jobs[0];
	const first = await fixture.claim(job);
	assert.ok(first);
	fixture.gateAbortReceipt();
	const original = await fixture.service.beginWrite({ claimId: first.claimId, fileName: 'aborted.wav', size: 4 });
	const aborting = fixture.service.abortWrite(original.writeId);
	await fixture.aborting;
	const release = fixture.service.releaseClaim(first.claimId);
	try { assert.equal(await fixture.claim(job), null); }
	finally { fixture.releaseAbortReceipt(); }
	await Promise.all([aborting, release]);
	const replacement = await fixture.claim(job);
	assert.ok(replacement);
	await sealDelivery(fixture.service, replacement.claimId);
	assert.equal((await completeDelivery(fixture.service, replacement)).state, 'completed');
});

test('a concurrent seal receipt cannot abandon the session already admitted', async context => {
	const fixture = await deliveryClaimFixture(context, 0);
	const claim = await fixture.claim(fixture.jobs[0]);
	assert.ok(claim);
	fixture.gateSealReceipt();
	const { writeId } = await fixture.service.beginWrite({ claimId: claim.claimId, fileName: 'preflight.wav', size: 4 });
	await fixture.service.writeChunk({ writeId, offset: 0, bytes: Uint8Array.of(1, 2, 3, 4) });
	const first = fixture.service.finishWrite(writeId);
	await fixture.sealed;
	const settled = Promise.allSettled([first, fixture.service.finishWrite(writeId)]);
	fixture.releaseSealReceipt();
	assert.deepEqual((await settled).map(outcome => outcome.status).sort(), ['fulfilled', 'rejected']);
	assert.equal((await completeDelivery(fixture.service, claim)).state, 'completed');
});

test('a late revocation cannot hide delivery after its root is reauthorized', async context => {
	const fixture = await deliveryClaimFixture(context, 0);
	const job = fixture.jobs[0];
	const claim = await fixture.claim(job);
	assert.ok(claim);
	fixture.gateAbortReceipt();
	await sealDelivery(fixture.service, claim.claimId);
	const revocation = fixture.service.revokeRoot(fixture.grantId);
	await fixture.aborting;
	try {
		await fixture.service.reauthorizeRoot(fixture.grantId, fixture.outputRoot);
	} finally { fixture.releaseAbortReceipt(); }
	assert.equal(await revocation, true);
	assert.equal(fixture.service.list({ currentProjectIdentity: claim.description.projectIdentity }).entries[0]?.state, 'queued');
	assert.ok(await fixture.claim(job));
});

test('a late reauthorization cannot queue delivery after its root is revoked again', async context => {
	const fixture = await deliveryClaimFixture(context, 0);
	const job = fixture.jobs[0];
	const claim = await fixture.claim(job);
	assert.ok(claim);
	await sealDelivery(fixture.service, claim.claimId);
	await fixture.service.revokeRoot(fixture.grantId);
	fixture.gateRemovalReceipt();
	const authorization = fixture.service.reauthorizeRoot(fixture.grantId, fixture.outputRoot);
	await fixture.removed;
	try {
		assert.equal(await fixture.service.revokeRoot(fixture.grantId), true);
	} finally { fixture.releaseRemovalReceipt(); }
	await authorization;
	assert.equal(fixture.service.list({ currentProjectIdentity: claim.description.projectIdentity })
		.entries[0]?.state, 'needs-authorization');
});

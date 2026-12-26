/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { observeSoundscaperDeliveryRoot } from '../desktop/soundscaper-delivery-root.ts';
import { SoundscaperDeliveryService } from '../desktop/soundscaper-delivery-service.ts';
import { createSoundscaperDeliveryDescriptionV1 } from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import { createSoundscaperPersistentAudioDeliveryPlanV1 } from '../src/common/editor/soundscaper-persistent-delivery-plan-v1.ts';
import { PROJECT } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { deliveryClaimFixture } from './helpers/soundscaper-delivery-claim-fixture.ts';
import { createSoundscaperDeliveryFilesystemFixture } from './helpers/soundscaper-delivery-filesystem-fixture.ts';

test('a late native root reauthorization leaves the newest revocation in force', async context => {
	const output = await mkdtemp(join(tmpdir(), 'soundscaper-reauthorize-'));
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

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

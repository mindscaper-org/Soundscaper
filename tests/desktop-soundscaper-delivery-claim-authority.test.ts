/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { observeSoundscaperDeliveryRoot } from '../desktop/soundscaper-delivery-root.ts';
import { SoundscaperDeliveryService } from '../desktop/soundscaper-delivery-service.ts';
import { createSoundscaperDesktopProjectLibraryHandshake } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { createSoundscaperDeliveryDescriptionV1 } from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import { createSoundscaperPersistentAudioDeliveryPlanV1 } from '../src/common/editor/soundscaper-persistent-delivery-plan-v1.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { completeDelivery, deliveryClaimFixture, deliveryDescription, sealDelivery } from './helpers/soundscaper-delivery-claim-fixture.ts';
import { createSoundscaperDeliveryFilesystemFixture } from './helpers/soundscaper-delivery-filesystem-fixture.ts';
import { allocateTestTempDirectory } from './helpers/test-temp-directory.ts';

for (const targeted of [false, true]) {
	test(`a ${targeted ? 'targeted' : 'queue-wide'} claim resolves correctly when its first job is cancelled during destination observation`, async context => {
		const fixture = await deliveryClaimFixture(context, 1);
		const [first, next] = fixture.jobs;
		fixture.gateRevalidation();
		const claiming = fixture.claim(targeted ? first : undefined);
		try {
			await fixture.revalidating;
			await fixture.service.cancel(first);
		} finally { fixture.releaseRevalidation(); }
		const claim = await claiming;
		const { entries } = fixture.service.list({ currentProjectIdentity: deliveryDescription(fixture.grantId).projectIdentity });
		if (targeted) {
			assert.equal(claim, null);
			assert.deepEqual(entries.map(({ state }) => state), ['cancelled', 'queued']);
			return;
		}
		assert.equal(claim?.jobId, next);
		assert.deepEqual(entries.map(({ state, attempt }) => [state, attempt]), [['cancelled', 0], ['running', 1]]);
		assert.ok(claim);
		await sealDelivery(fixture.service, claim.claimId);
		assert.equal((await completeDelivery(fixture.service, claim)).state, 'completed');
	});
}

test('a delivery claim rechecks committed project, destination and job authority after directory observation', async context => {
	const appDataPath = await allocateTestTempDirectory('soundscaper-claim-authority-');
	const output = join(appDataPath, 'output');
	const databasePath = join(appDataPath, 'delivery.sqlite');
	await mkdir(output);
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'claim-authority' },
		onLeaseLost: () => undefined, testControl: null,
	}).catch(async (error: unknown) => { await rm(appDataPath, { recursive: true, force: true }); throw error; });
	context.after(async () => {
		try { await main.close(); }
		finally { await rm(appDataPath, { recursive: true, force: true }); }
	});
	const session = main.openSession(handshake);
	const project = createSoundscaperProject({ id: 'claim-authority-project', title: 'The original mix' });
	await session.beginPublication({ publicationId: '1'.repeat(48), expectedMetadataRevision: 0, expectedProject: null, project, bodies: [] });
	const first = await session.finishPublication({ publicationId: '1'.repeat(48) });
	let onObservation: (() => Promise<void>) | undefined;
	const queue = await SoundscaperDeliveryService.start({
		databasePath, filesystem: createSoundscaperDeliveryFilesystemFixture(join(appDataPath, 'private')),
		async readProjectIdentity(projectId) {
			const bundle = await session.readProjectBundle(projectId);
			return bundle && { projectId, projectRevision: bundle.project.projectRevision, projectSha256: bundle.project.sha256 };
		},
		async observeRoot(path) {
			const hold = onObservation;
			onObservation = undefined;
			try { return await observeSoundscaperDeliveryRoot(path); }
			finally { await hold?.(); }
		},
	});
	try {
		const { grantId } = await queue.authorizeRoot(output);
		async function enqueue(bundle: typeof first) {
			const projectIdentity = { projectId: project.id, projectRevision: bundle.project.projectRevision, projectSha256: bundle.project.sha256 };
			const description = createSoundscaperDeliveryDescriptionV1({ label: bundle.project.name, projectIdentity, destinationGrantId: grantId,
				plan: createSoundscaperPersistentAudioDeliveryPlanV1({
					settings: { format: 'wav', sampleRate: 48_000 }, exportPlan: { format: 'wav', sampleRate: 48_000, range: 'project' },
				}),
			});
			const authority = { projectIdentity, planFingerprint: description.planFingerprint };
			const job = await queue.enqueue(description, null, {
				projectIdentity, planFingerprints: [description.planFingerprint], saved: true, clean: true, named: true,
			});
			return { jobId: job.jobId, authority };
		}
		async function whileClaimObserves(job: Awaited<ReturnType<typeof enqueue>>, action: () => Promise<void>) {
			let reportObserved!: () => void;
			let releaseObservation!: () => void;
			const observed = new Promise<void>(resolve => { reportObserved = resolve; });
			const held = new Promise<void>(resolve => { releaseObservation = resolve; });
			onObservation = async () => { reportObserved(); await held; };
			const claim = queue.claimNext(job.authority, job.jobId);
			try {
				await Promise.race([observed, claim]);
				await action();
			} finally { releaseObservation(); await Promise.allSettled([claim]); }
			return { claim };
		}
		const old = await enqueue(first);
		let changed: typeof first | undefined;
		const { claim: outdated } = await whileClaimObserves(old, async () => {
			const updated = { ...project, revision: 1, title: 'The edited mix' };
			await session.beginPublication({ publicationId: '2'.repeat(48), expectedMetadataRevision: first.metadataRevision,
				expectedProject: { projectRevision: first.project.projectRevision, projectSha256: first.project.sha256 }, project: updated, bodies: [] });
			changed = await session.finishPublication({ publicationId: '2'.repeat(48) });
		});
		await assert.rejects(outdated, /delivery project changed/u);
		using database = new DatabaseSync(databasePath);
		const persisted = database.prepare('SELECT state, attempt, claim_id FROM delivery_queue WHERE job_id = ?');
		assert.deepEqual({ ...persisted.get(old.jobId) }, { state: 'queued', attempt: 0, claim_id: null });
		assert.ok(changed);
		const current = await enqueue(changed);
		const { claim: oldGrant } = await whileClaimObserves(current, async () => {
			assert.equal(await queue.revokeRoot(grantId), true);
			assert.deepEqual(await queue.reauthorizeRoot(grantId, output), { grantId });
		});
		assert.equal(await oldGrant, null);
		assert.deepEqual({ ...persisted.get(current.jobId) }, { state: 'queued', attempt: 0, claim_id: null });
		const fresh = await queue.claimNext(current.authority, current.jobId);
		assert.ok(fresh);
		assert.equal(fresh.jobId, current.jobId);
		assert.deepEqual({ ...persisted.get(current.jobId) }, { state: 'running', attempt: 1, claim_id: fresh.claimId });
		assert.equal(queue.events().events.filter(({ type }) => type === 'claimed').length, 1);
		await queue.releaseClaim(fresh.claimId);

		const moved = join(appDataPath, 'temporarily-moved');
		for (const expectedAttempt of [2, 3]) {
			const missingRoot = expectedAttempt === 2;
			if (missingRoot) await rename(output, moved);
			const { claim: olderObservation } = await whileClaimObserves(current, async () => {
				if (missingRoot) await rename(moved, output);
				const newer = await queue.claimNext(current.authority, current.jobId);
				assert.ok(newer);
				assert.deepEqual({ ...persisted.get(current.jobId) }, { state: 'running', attempt: expectedAttempt, claim_id: newer.claimId });
				await queue.releaseClaim(newer.claimId);
			});
			assert.equal(await olderObservation, null, 'the earlier observation cannot claim a more recent attempt');
			assert.deepEqual({ ...persisted.get(current.jobId) }, { state: 'queued', attempt: expectedAttempt, claim_id: null });
		}
		const recovered = await queue.claimNext(current.authority, current.jobId);
		assert.ok(recovered);
		await sealDelivery(queue, recovered.claimId);
		assert.equal((await completeDelivery(queue, recovered)).state, 'completed');
	} finally { await queue.close(); }
});

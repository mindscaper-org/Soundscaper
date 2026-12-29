/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readdir, readFile, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { SoundscaperDeliveryRootStore, type SoundscaperDeliveryRoot } from '../desktop/soundscaper-delivery-root.ts';
import { deferred } from './helpers/async-test-control.ts';
import { completeDelivery, deliveryClaimFixture, sealDelivery } from './helpers/soundscaper-delivery-claim-fixture.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

for (const state of ['restored', 'restored twice', 'missing'] as const) {
	test(`delivery completion handles a sealed destination that is ${state} during observation`, { timeout: 10_000 }, async context => {
		const fixture = await deliveryClaimFixture(context, 0);
		const { service, grantId, outputRoot, privateStagingRoot } = fixture;
		const jobId = fixture.jobs[0];
		const claim = await fixture.claim(jobId);
		assert.ok(claim);
		await sealDelivery(service, claim.claimId);
		using database = new DatabaseSync(join(dirname(outputRoot), 'delivery.sqlite'));
		const journal = database.prepare('SELECT phase FROM delivery_publication_journal WHERE job_id = ?');
		const queue = database.prepare('SELECT claim_id, staging_recovery_token FROM delivery_queue WHERE job_id = ?');
		const liveStage = queue.get(jobId);
		assert.equal(liveStage?.claim_id, claim.claimId);
		assert.ok(liveStage?.staging_recovery_token);
		const currentState = () => service.list({ currentProjectIdentity: claim.description.projectIdentity })
			.entries.find(job => job.jobId === jobId)?.state;

		const gone = join(dirname(outputRoot), 'detached-destination');
		let detached = false;
		const detach = async () => { await rename(outputRoot, gone); detached = true; };
		const restore = async () => { await rename(gone, outputRoot); detached = false; };
		const held = createFixtureArray(state === 'restored twice' ? 2 : 1, () => ({
			observed: deferred<boolean>(), release: deferred<void>(),
		}));
		let observations = 0;
		const revalidate = SoundscaperDeliveryRootStore.prototype.revalidate;
		const probe = context.mock.method(SoundscaperDeliveryRootStore.prototype, 'revalidate', async function (
			this: SoundscaperDeliveryRootStore, root: SoundscaperDeliveryRoot,
		) {
			const gate = held[observations++];
			const valid = await revalidate.call(this, root);
			if (gate) {
				gate.observed.resolve(valid);
				await gate.release.promise;
			}
			return valid;
		});
		await detach();
		const completion = completeDelivery(service, claim).then(result => ({ result }), (error: unknown) => ({ error }));
		try {
			for (const [index, gate] of held.entries()) {
				const result = await Promise.race([gate.observed.promise,
					completion.then(() => assert.fail('completion did not wait for the missing destination observation'))]);
				assert.equal(result, false);
				assert.deepEqual(queue.get(jobId), liveStage);
				assert.equal(journal.get(jobId), undefined);
				assert.deepEqual(await readdir(gone), []);
				if (state !== 'missing') {
					await restore();
					assert.deepEqual(await service.reauthorizeRoot(grantId, outputRoot), { grantId });
					if (index + 1 < held.length) await detach();
				}
				gate.release.resolve();
			}
			const settled = await completion;
			if (state === 'missing') {
				assert.equal(observations, 1);
				assert.ok('error' in settled);
				assert.match(String(settled.error), /destination needs authorization/u);
				assert.equal(currentState(), 'needs-authorization');
				assert.equal(journal.get(jobId), undefined);
				assert.deepEqual(await readdir(gone), []);
				assert.equal((await readdir(privateStagingRoot)).length, 1);
				return;
			}
			if (state === 'restored twice') {
				assert.ok('error' in settled);
				assert.match(String(settled.error), /authorization changed again/u);
				assert.equal(observations, 2);
				assert.equal(currentState(), 'running');
				assert.deepEqual(queue.get(jobId), liveStage);
				assert.equal(journal.get(jobId), undefined);
				assert.deepEqual(await readdir(outputRoot), []);
				assert.equal((await completeDelivery(service, claim)).state, 'completed');
			} else {
				assert.equal(currentState(), 'completed');
				assert.ok('result' in settled);
				assert.equal(settled.result.state, 'completed');
				assert.equal(observations, 2);
			}
			assert.equal(currentState(), 'completed');
			assert.deepEqual(new Uint8Array(await readFile(join(outputRoot, 'preflight.wav'))), Uint8Array.of(1, 2, 3, 4));
			assert.deepEqual(await readdir(privateStagingRoot), []);
		} finally {
			for (const gate of held) gate.release.resolve();
			await completion;
			if (detached) await restore();
			probe.mock.restore();
		}
	});
}

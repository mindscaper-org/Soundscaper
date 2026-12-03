/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { observeSoundscaperDeliveryRoot } from '../desktop/soundscaper-delivery-root.ts';
import { SoundscaperDeliveryService } from '../desktop/soundscaper-delivery-service.ts';
import { createSoundscaperDeliveryDescriptionV1 } from
	'../src/common/editor/soundscaper-delivery-contract-v1.ts';
import { createSoundscaperPersistentAudioDeliveryPlanV1 } from
	'../src/common/editor/soundscaper-persistent-delivery-plan-v1.ts';
import { description } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { createSoundscaperDeliveryFilesystemFixture } from
	'./helpers/soundscaper-delivery-filesystem-fixture.ts';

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

async function deliveryClaimFixture(context: import('node:test').TestContext, expectedRevalidations: number) {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-claim-race-'));
	const outputRoot = join(root, 'outputs');
	await mkdir(outputRoot);
	const revalidating = deferred<void>();
	const releaseRevalidation = deferred<void>();
	let raceClaims = false;
	let revalidations = 0;
	const service = await SoundscaperDeliveryService.start({
		databasePath: join(root, 'delivery.sqlite'),
		filesystem: createSoundscaperDeliveryFilesystemFixture(join(root, 'private-staging')),
		readProjectIdentity: async (projectId: string) => projectId === 'album-project'
			? { projectId, projectRevision: 17, projectSha256: 'a'.repeat(64) }
			: null,
		observeRoot: async (path: unknown) => {
			if (raceClaims) {
				revalidations += 1;
				if (revalidations === expectedRevalidations) revalidating.resolve();
				await releaseRevalidation.promise;
			}
			return observeSoundscaperDeliveryRoot(path);
		},
	});
	context.after(async () => {
		try { await service.close(); } finally { await rm(root, { recursive: true, force: true }); }
	});
	const grant = await service.authorizeRoot(outputRoot);
	const queued = deliveryDescription(grant.grantId);
	const first = await service.enqueue(queued, null, admission(queued));
	const second = await service.enqueue(queued, null, admission(queued));
	return {
		service,
		jobs: [first.jobId, second.jobId] as const,
		claim: (jobId?: string) => service.claimNext(authority(queued), jobId),
		gateRevalidation: () => { raceClaims = true; },
		revalidating: revalidating.promise,
		releaseRevalidation: releaseRevalidation.resolve,
		removeDestination: () => rename(outputRoot, join(root, 'moved')),
	};
}

function deliveryDescription(destinationGrantId: string) {
	return createSoundscaperDeliveryDescriptionV1({
		label: 'Album master', projectIdentity: description().projectIdentity, destinationGrantId,
		plan: createSoundscaperPersistentAudioDeliveryPlanV1({
			settings: { format: 'wav', sampleRate: 48_000 },
			exportPlan: { format: 'wav', sampleRate: 48_000, range: 'project' },
		}),
	});
}

function authority(value: ReturnType<typeof deliveryDescription>) {
	return Object.freeze({
		projectIdentity: value.projectIdentity,
		planFingerprint: value.planFingerprint,
	});
}

function admission(value: ReturnType<typeof deliveryDescription>) {
	return Object.freeze({
		projectIdentity: value.projectIdentity,
		planFingerprints: Object.freeze([value.planFingerprint]),
		saved: true as const, clean: true as const, named: true as const,
	});
}

function deferred<Value>() {
	let resolve!: (value: Value | PromiseLike<Value>) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<Value>((resolvePromise, rejectPromise) => {
		resolve = resolvePromise;
		reject = rejectPromise;
	});
	return { promise, resolve, reject };
}

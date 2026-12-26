/* SPDX-License-Identifier: AGPL-3.0-only */

import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import type { SoundscaperDeliveryFilesystemAuthority } from '../../desktop/soundscaper-delivery-filesystem-authority.ts';
import { observeSoundscaperDeliveryRoot } from '../../desktop/soundscaper-delivery-root.ts';
import { SoundscaperDeliveryService } from '../../desktop/soundscaper-delivery-service.ts';
import { createSoundscaperDeliveryDescriptionV1 } from
	'../../src/common/editor/soundscaper-delivery-contract-v1.ts';
import { createSoundscaperPersistentAudioDeliveryPlanV1 } from
	'../../src/common/editor/soundscaper-persistent-delivery-plan-v1.ts';
import { description, result } from './soundscaper-delivery-adapter-fixtures.ts';
import { createSoundscaperDeliveryFilesystemFixture } from './soundscaper-delivery-filesystem-fixture.ts';

export async function sealDelivery(service: SoundscaperDeliveryService, claimId: string): Promise<void> {
	const { writeId } = await service.beginWrite({ claimId, fileName: 'preflight.wav', size: 4 });
	await service.writeChunk({ writeId, offset: 0, bytes: Uint8Array.of(1, 2, 3, 4) });
	await service.finishWrite(writeId);
}

export function completeDelivery(
	service: SoundscaperDeliveryService,
	claim: NonNullable<Awaited<ReturnType<SoundscaperDeliveryService['claimNext']>>>,
	revalidateAuthority = (): ReturnType<typeof authority> | Promise<ReturnType<typeof authority>> => authority(claim.description),
) {
	const current = authority(claim.description);
	return service.complete({
		claimId: claim.claimId, report: result(claim.description, 4, undefined, 'preflight.wav').report,
		currentAuthority: current, revalidateAuthority,
	});
}

export async function deliveryClaimFixture(context: TestContext, expectedRevalidations: number, now?: () => number) {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-claim-race-'));
	const outputRoot = join(root, 'outputs');
	await mkdir(outputRoot);
	const revalidating = deferred<void>();
	const releaseRevalidation = deferred<void>();
	const readingProject = deferred<void>();
	const releaseProjectRead = deferred<void>();
	const stageReady = deferred<void>();
	const stageReceipt = deferred<void>();
	const sealed = deferred<void>();
	const sealReceipt = deferred<void>();
	const aborting = deferred<void>();
	const abortReceipt = deferred<void>();
	const abandoning = deferred<void>();
	const finishAbandonment = deferred<void>();
	const removed = deferred<void>();
	const removalReceipt = deferred<void>();
	const published = deferred<void>();
	const publishedReceipt = deferred<void>();
	const privateStagingRoot = join(root, 'private-staging');
	const filesystem = createSoundscaperDeliveryFilesystemFixture(privateStagingRoot);
	let raceClaims = false;
	let raceProjectRead = false;
	let raceStageReceipt = false;
	let raceSealReceipt = false;
	let raceAbortReceipt = false;
	let holdAbandonment = false;
	let raceRemovalReceipt = false;
	let racePublishedReceipt = false;
	let revalidations = 0;
	let recoveryRemovals = 0;
	const service = await SoundscaperDeliveryService.start({
		databasePath: join(root, 'delivery.sqlite'),
		...(now ? { now } : {}),
		filesystem: {
			...filesystem,
			async removeRecovered(...args: Parameters<SoundscaperDeliveryFilesystemAuthority['removeRecovered']>) {
				recoveryRemovals += 1;
				const receipt = await filesystem.removeRecovered(...args);
				if (raceRemovalReceipt) {
					raceRemovalReceipt = false;
					removed.resolve();
					await removalReceipt.promise;
				}
				return receipt;
			},
			async open(request: Parameters<SoundscaperDeliveryFilesystemAuthority['open']>[0]) {
				const stage = await filesystem.open(request);
				if (raceStageReceipt) {
					stageReady.resolve();
					await stageReceipt.promise;
				}
				if (raceSealReceipt) {
					raceSealReceipt = false;
					const seal = stage.seal.bind(stage);
					context.mock.method(stage, 'seal', async (...args: Parameters<typeof seal>) => {
						const receipt = await seal(...args);
						sealed.resolve();
						await sealReceipt.promise;
						return receipt;
					});
				}
				if (raceAbortReceipt) {
					raceAbortReceipt = false;
					const abort = stage.abort.bind(stage);
					context.mock.method(stage, 'abort', async () => {
						const receipt = await abort();
						aborting.resolve();
						await abortReceipt.promise;
						return receipt;
					});
				}
				if (holdAbandonment) {
					holdAbandonment = false;
					const abandon = stage.abandon.bind(stage);
					context.mock.method(stage, 'abandon', async () => {
						abandoning.resolve();
						await finishAbandonment.promise;
						await abandon();
					});
				}
				if (racePublishedReceipt) {
					const publish = stage.publish.bind(stage);
					context.mock.method(stage, 'publish', async (...args: Parameters<typeof stage.publish>) => {
						const receipt = await publish(...args);
						published.resolve();
						await publishedReceipt.promise;
						return receipt;
					});
				}
				return stage;
			},
		},
		readProjectIdentity: async (projectId: string) => {
			if (raceProjectRead) {
				raceProjectRead = false;
				readingProject.resolve();
				await releaseProjectRead.promise;
			}
			return projectId === 'album-project'
				? { projectId, projectRevision: 17, projectSha256: 'a'.repeat(64) } : null;
		},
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
		service, privateStagingRoot, outputRoot,
		grantId: grant.grantId,
		jobs: [first.jobId, second.jobId] as const,
		claim: (jobId?: string) => service.claimNext(authority(queued), jobId),
		enqueue: () => service.enqueue(queued, null, admission(queued)),
		gateRevalidation: () => { raceClaims = true; },
		revalidationCount: () => revalidations,
		recoveryRemovalCount: () => recoveryRemovals,
		revalidating: revalidating.promise,
		releaseRevalidation: releaseRevalidation.resolve,
		gateProjectRead: () => { raceProjectRead = true; },
		readingProject: readingProject.promise,
		releaseProjectRead: releaseProjectRead.resolve,
		gateStageReceipt: () => { raceStageReceipt = true; },
		stageReady: stageReady.promise,
		releaseStageReceipt: stageReceipt.resolve,
		gateSealReceipt: () => { raceSealReceipt = true; },
		sealed: sealed.promise,
		releaseSealReceipt: sealReceipt.resolve,
		gateAbortReceipt: () => { raceAbortReceipt = true; },
		aborting: aborting.promise,
		releaseAbortReceipt: abortReceipt.resolve,
		gateAbandonment: () => { holdAbandonment = true; },
		abandoning: abandoning.promise,
		releaseAbandonment: finishAbandonment.resolve,
		gateRemovalReceipt: () => { raceRemovalReceipt = true; },
		removed: removed.promise,
		releaseRemovalReceipt: removalReceipt.resolve,
		gatePublishedReceipt: () => { racePublishedReceipt = true; },
		published: published.promise,
		releasePublishedReceipt: publishedReceipt.resolve,
		removeDestination: () => rename(outputRoot, join(root, 'moved')),
	};
}

export function deliveryDescription(destinationGrantId: string, sampleRate = 48_000) {
	return createSoundscaperDeliveryDescriptionV1({
		label: 'Album master', projectIdentity: description().projectIdentity, destinationGrantId,
		plan: createSoundscaperPersistentAudioDeliveryPlanV1({
			settings: { format: 'wav', sampleRate },
			exportPlan: { format: 'wav', sampleRate, range: 'project' },
		}),
	});
}

export function authority(value: ReturnType<typeof deliveryDescription>) {
	return Object.freeze({
		projectIdentity: value.projectIdentity,
		planFingerprint: value.planFingerprint,
	});
}

export function admission(value: ReturnType<typeof deliveryDescription>) {
	return Object.freeze({
		projectIdentity: value.projectIdentity,
		planFingerprints: Object.freeze([value.planFingerprint]),
		saved: true as const, clean: true as const, named: true as const,
	});
}

export function deferred<Value>() {
	let resolve!: (value: Value | PromiseLike<Value>) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<Value>((resolvePromise, rejectPromise) => {
		resolve = resolvePromise;
		reject = rejectPromise;
	});
	return { promise, resolve, reject };
}

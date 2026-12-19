/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { DeliveryReport } from '../src/common/editor/delivery-report.ts';
import type { DeliveryBatch } from '../src/common/editor/delivery-batch.ts';
import {
	createSoundscaperPersistentAudioDeliveryPlanV1,
	validateSoundscaperPersistentDeliveryBatchMemberV1,
} from '../src/common/editor/soundscaper-persistent-delivery-plan-v1.ts';
import {
	fingerprintSoundscaperDeliveryPlanV1,
} from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import {
	createSoundscaperPersistentDeliveryControllerComposition,
} from '../src/common/editor/controller/export/soundscaper-persistent-delivery-controller-composition.ts';
import type {
	SoundscaperPersistentDeliveryEnqueueRequest,
	SoundscaperPersistentDeliverySummary,
} from '../src/common/editor/controller/export/internal/delivery/soundscaper-persistent-delivery-ui-service.ts';

const PROJECT_SHA = 'ab'.repeat(32);
const PROJECT_IDENTITY = Object.freeze({
	projectId: 'project-1', projectRevision: 7, projectSha256: PROJECT_SHA,
});
const SETTINGS = Object.freeze({ format: 'flac', mode: 'mix', range: 'project' });
const EXPORT_PLAN = Object.freeze({ format: 'flac', outputFrames: 48_000, version: 1 });
const PLAN = createSoundscaperPersistentAudioDeliveryPlanV1({
	settings: SETTINGS,
	exportPlan: EXPORT_PLAN,
	batch: {
		batchId: 'batch-1', memberId: 'member-1', presetId: 'preset-flac',
		target: { kind: 'project' }, mode: 'mix',
	},
});
const PLAN_SHA = fingerprintSoundscaperDeliveryPlanV1(PLAN).sha256;
const JOB_ID = '11'.repeat(24);
const CLAIM_ID = '22'.repeat(24);
const BATCH: DeliveryBatch = Object.freeze({
	batchId: 'batch-1', members: [queuedEntry().batchMember!],
});


test('browser composition preserves the session-only delivery queue', () => {
	assert.equal(createSoundscaperPersistentDeliveryControllerComposition({
		bridge: null,
	} as never), null);
});

test('persistent delivery labels and identifiers reject invisible format and separator characters', () => {
	assert.throws(() => createSoundscaperPersistentAudioDeliveryPlanV1({
		settings: SETTINGS, exportPlan: EXPORT_PLAN,
		batch: {
			batchId: 'batch\u200b', memberId: 'member-1', presetId: 'preset-flac',
			target: { kind: 'project' }, mode: 'mix',
		},
	}), /batchId.*invalid/iu);
	assert.throws(() => validateSoundscaperPersistentDeliveryBatchMemberV1({
		memberId: 'member-1', label: 'FLAC\u2028master', presetId: 'preset-flac',
		target: { kind: 'region', id: 'region\u2029hidden' }, mode: 'mix', settings: SETTINGS,
	}), /label|target id|invalid/iu);
});

test('desktop composition starts the persistent worker and wakes it after queue resume', async () => {
	const fixture = compositionFixture({ entries: [] });
	const composition = createSoundscaperPersistentDeliveryControllerComposition(fixture.runtime);
	assert.ok(composition);
	await composition.ready;
	assert.equal(composition.queue.persistent, true);
	const before = fixture.calls.list;
	await composition.queue.resume();
	assert.ok(fixture.calls.list > before, 'resuming wakes the renderer worker');
	await composition.dispose();
	assert.equal(fixture.calls.unsubscribe, 1);
});

test('resuming confirms the durable action while the queued export is still rendering', async () => {
	const fixture = compositionFixture({ entries: [queuedEntry()] });
	const composition = createSoundscaperPersistentDeliveryControllerComposition(fixture.runtime);
	assert.ok(composition);
	await fixture.executing;
	let resumed = false;
	const resume = composition.queue.resume().then(() => { resumed = true; });
	await new Promise<void>((resolve) => setImmediate(resolve));
	const resumedDuringRender = resumed;
	await composition.dispose();
	await resume;
	assert.equal(resumedDuringRender, true);
});

test('another project change invalidates an export started by a previous authority transition', async () => {
	const fixture = compositionFixture({ entries: [], startWithoutSavedProject: true });
	const composition = createSoundscaperPersistentDeliveryControllerComposition(fixture.runtime);
	assert.ok(composition);
	await composition.ready;
	fixture.setEntries([queuedEntry()]);
	fixture.setSaved(true);
	fixture.publish();
	await fixture.executing;
	fixture.setSaved(false);
	fixture.publish();
	await new Promise<void>((resolve) => setImmediate(resolve));
	const cancelled = fixture.calls.cancelExport;
	fixture.stopExecution();
	await composition.dispose();
	assert.equal(cancelled, 1);
});

test('persistent delivery waits until the open project matches its saved Scape file', async () => {
	const fixture = compositionFixture({ entries: [] });
	let fileCurrent = false;
	const composition = createSoundscaperPersistentDeliveryControllerComposition({
		...fixture.runtime,
		hasCurrentScapeFile: () => Promise.resolve(fileCurrent),
	});
	assert.ok(composition);
	await composition.ready;
	assert.ok(fixture.calls.openProjectBindings.every(id => id === null));
	await assert.rejects(composition.queue.enqueueBatch(BATCH), /save.*sscape/iu);
	fileCurrent = true;
	await composition.queue.resume();
	assert.equal(fixture.calls.openProjectBindings.at(-1), PROJECT_IDENTITY.projectId);
	await composition.dispose();
});

for (const saved of [false, true]) {
	test(`queueing saves the exact chosen project and submits its batch (library saved=${saved})`, async (context) => {
		const fixture = compositionFixture({ entries: [], startWithoutSavedProject: !saved });
		const operations: string[] = [];
		let fileCurrent = false;
		const composition = createSoundscaperPersistentDeliveryControllerComposition({
			...fixture.runtime,
			bridge: {
				...fixture.runtime.bridge,
				selectDestination: async () => { operations.push('select'); return { grantId: 'cd'.repeat(24) }; },
				enqueueBatch: async (request: SoundscaperPersistentDeliveryEnqueueRequest) => {
					operations.push('enqueue');
					assert.deepEqual(request.admission.projectIdentity, PROJECT_IDENTITY);
					assert.equal(request.items[0]?.batch.batchId, BATCH.batchId);
					return [queuedEntry()];
				},
			},
			hasCurrentScapeFile: async () => fileCurrent,
			saveProjectFile: async () => {
				operations.push('save');
				fileCurrent = true;
				fixture.setSaved(true);
				fixture.publish();
				return true;
			},
		});
		assert.ok(composition);
		context.after(() => composition.dispose());
		await composition.ready;
		assert.deepEqual(await composition.queue.enqueueBatch(BATCH), [JOB_ID]);
		assert.deepEqual(operations, ['select', 'save', 'enqueue']);
		assert.deepEqual(await composition.queue.enqueueBatch(BATCH), [JOB_ID]);
		assert.deepEqual(operations, ['select', 'save', 'enqueue', 'enqueue']);
	});
}

for (const canceled of ['destination', 'project save']) {
	test(`dismissing the ${canceled} picker does not enqueue a delivery`, async (context) => {
		const fixture = compositionFixture({ entries: [] });
		let saves = 0;
		const composition = createSoundscaperPersistentDeliveryControllerComposition({
			...fixture.runtime,
			bridge: {
				...fixture.runtime.bridge,
				selectDestination: async () => canceled === 'destination' ? null : { grantId: 'cd'.repeat(24) },
				enqueueBatch: async () => assert.fail('A canceled request must not reach admission.'),
			},
			hasCurrentScapeFile: async () => false,
			saveProjectFile: async () => { saves++; return false; },
		});
		assert.ok(composition);
		context.after(() => composition.dispose());
		await composition.ready;
		assert.deepEqual(await composition.queue.enqueueBatch(BATCH), []);
		assert.equal(saves, canceled === 'destination' ? 0 : 1);
	});
}

test('saving cannot deliver a revision that changed while the Queue request was pending', async (context) => {
	const fixture = compositionFixture({ entries: [] });
	const composition = createSoundscaperPersistentDeliveryControllerComposition({
		...fixture.runtime,
		bridge: {
			...fixture.runtime.bridge,
			enqueueBatch: async () => assert.fail('A changed revision must not be queued.'),
		},
		hasCurrentScapeFile: async () => false,
		saveProjectFile: async () => { fixture.project.revision += 1; return true; },
	});
	assert.ok(composition);
	context.after(() => composition.dispose());
	await composition.ready;
	await assert.rejects(composition.queue.enqueueBatch(BATCH), { name: 'AbortError' });
});

test('switching project while the destination picker is open leaves the new project unsaved', async (context) => {
	const fixture = compositionFixture({ entries: [] });
	const composition = createSoundscaperPersistentDeliveryControllerComposition({
		...fixture.runtime,
		bridge: {
			...fixture.runtime.bridge,
			selectDestination: async () => {
				fixture.project.id = 'other-project';
				return { grantId: 'cd'.repeat(24) };
			},
			enqueueBatch: async () => assert.fail('A batch belongs to its original project.'),
		},
		hasCurrentScapeFile: async () => false,
		saveProjectFile: async () => assert.fail('A different project must not be saved for this action.'),
	});
	assert.ok(composition);
	context.after(() => composition.dispose());
	await composition.ready;
	await assert.rejects(composition.queue.enqueueBatch(BATCH), /Project generation changed/u);
});

test('an edited project cancels and releases its exact active claim', async () => {
	const fixture = compositionFixture({ entries: [queuedEntry()] });
	const composition = createSoundscaperPersistentDeliveryControllerComposition(fixture.runtime);
	assert.ok(composition);
	await fixture.executing;
	fixture.project.revision += 1;
	fixture.publish();
	await fixture.released;
	assert.equal(fixture.calls.cancelExport, 1);
	assert.deepEqual(fixture.calls.releases, [CLAIM_ID]);
	assert.equal(fixture.calls.complete, 0);
	assert.equal(fixture.calls.openProjectBindings.at(-1), null,
		'the renderer clears main-owned open-generation authority when its project changes');
	await composition.dispose();
});

test('cancelling a running row aborts its ordinary export before main settles the job', async () => {
	const fixture = compositionFixture({ entries: [queuedEntry()] });
	const composition = createSoundscaperPersistentDeliveryControllerComposition(fixture.runtime);
	assert.ok(composition);
	await fixture.executing;
	await composition.queue.cancel(JOB_ID);
	assert.equal(fixture.calls.cancelExport, 1);
	assert.deepEqual(fixture.calls.releases, [CLAIM_ID]);
	assert.deepEqual(fixture.calls.cancelJobs, [JOB_ID]);
	await composition.dispose();
});

test('resuming during cancellation cannot reclaim the row before main cancels it', async () => {
	const fixture = compositionFixture({ entries: [queuedEntry()], deferCancellation: true });
	const composition = createSoundscaperPersistentDeliveryControllerComposition(fixture.runtime);
	assert.ok(composition);
	await fixture.executing;
	const cancelling = composition.queue.cancel(JOB_ID);
	await composition.queue.resume();
	fixture.releaseCancellation();
	await new Promise<void>((resolve) => setImmediate(resolve));
	const executions = fixture.calls.executions;
	fixture.stopExecution();
	await cancelling;
	await composition.dispose();
	assert.equal(executions, 1);
});

test('successfully retried rows begin delivery when another batch retry is refused', async () => {
	const first = queuedEntry();
	const fixture = compositionFixture({ entries: [{ ...first, state: 'failed' }, {
		...first, jobId: 'aa'.repeat(24), state: 'failed', batchMember: { ...first.batchMember!, memberId: 'member-2' },
	}] });
	const composition = createSoundscaperPersistentDeliveryControllerComposition(fixture.runtime);
	assert.ok(composition);
	await composition.ready;
	await new Promise<void>((resolve) => setImmediate(resolve));
	await assert.rejects(composition.queue.retryBatchFailures('batch-1'), /row already changed/u);
	await new Promise<void>((resolve) => setImmediate(resolve));
	const executions = fixture.calls.executions;
	await composition.dispose();
	assert.equal(executions, 1);
});

test('cancellation while the first progress update is pending does not start rendering', async () => {
	const fixture = compositionFixture({ entries: [queuedEntry()], deferProgress: 0 });
	const composition = createSoundscaperPersistentDeliveryControllerComposition(fixture.runtime);
	assert.ok(composition);
	await fixture.progressStarted;
	const cancelling = composition.queue.cancel(JOB_ID);
	fixture.releaseInitialProgress();
	await cancelling;
	await composition.dispose();
	assert.equal(fixture.calls.executions, 0);
	assert.deepEqual(fixture.calls.releases, [CLAIM_ID]);
});

test('cancellation while the final progress update is pending does not publish an artifact', async () => {
	const fixture = compositionFixture({ entries: [queuedEntry()], deferProgress: 1 });
	const composition = createSoundscaperPersistentDeliveryControllerComposition(fixture.runtime);
	assert.ok(composition);
	await fixture.progressStarted;
	const cancelling = composition.queue.cancel(JOB_ID);
	fixture.releaseInitialProgress();
	await cancelling;
	await composition.dispose();
	assert.equal(fixture.calls.complete, 0);
	assert.deepEqual(fixture.calls.cancelJobs, [JOB_ID]);
});

test('a failed project-authority transition does not wedge later project changes', async () => {
	const fixture = compositionFixture({ entries: [] });
	const composition = createSoundscaperPersistentDeliveryControllerComposition(fixture.runtime);
	assert.ok(composition);
	await composition.ready;
	fixture.failNextAuthorityClear();
	fixture.project.revision += 1;
	fixture.publish();
	await fixture.backgroundFailure;
	fixture.project.revision += 1;
	fixture.publish();
	await new Promise<void>((resolve) => setImmediate(resolve));
	await new Promise<void>((resolve) => setImmediate(resolve));
	assert.ok(fixture.calls.openProjectBindings.filter((projectId) => projectId === null).length >= 2,
		'a later project transition must retry clearing stale main authority');
	await composition.dispose();
});

test('workspace disposal clears authority after an in-flight startup binding settles', async () => {
	const fixture = compositionFixture({ entries: [], deferInitialAuthority: true });
	const composition = createSoundscaperPersistentDeliveryControllerComposition(fixture.runtime);
	assert.ok(composition);
	const disposal = composition.dispose();
	fixture.releaseInitialAuthority();
	await Promise.all([composition.ready, disposal]);
	assert.equal(fixture.calls.settledProjectBindings.at(-1), null,
		'startup must not restore main authority after workspace disposal clears it');
});

function compositionFixture(options: Readonly<{
	entries: readonly SoundscaperPersistentDeliverySummary[];
	deferInitialAuthority?: boolean;
	deferProgress?: number;
	deferCancellation?: boolean;
	startWithoutSavedProject?: boolean;
}>) {
	let entries = [...options.entries];
	let saved = !options.startWithoutSavedProject;
	let listener: (() => void) | null = null;
	let rejectExecution: ((error: unknown) => void) | null = null;
	let signalExecuting: (() => void) | null = null;
	let signalReleased: (() => void) | null = null;
	let signalBackgroundFailure: (() => void) | null = null;
	let authorityClearFailure: Error | null = null;
	let releaseInitialAuthority: () => void = () => undefined;
	let releaseInitialProgress: () => void = () => undefined;
	let releaseCancellation: () => void = () => undefined;
	const cancellation = options.deferCancellation
		? new Promise<void>((resolve) => { releaseCancellation = resolve; }) : Promise.resolve();
	let signalProgressStarted!: () => void;
	const progressStarted = new Promise<void>((resolve) => { signalProgressStarted = resolve; });
	const initialProgress = options.deferProgress !== undefined
		? new Promise<void>((resolve) => { releaseInitialProgress = resolve; }) : Promise.resolve();
	const executing = new Promise<void>((resolve) => { signalExecuting = resolve; });
	const released = new Promise<void>((resolve) => { signalReleased = resolve; });
	const backgroundFailure = new Promise<void>((resolve) => { signalBackgroundFailure = resolve; });
	const initialAuthority = options.deferInitialAuthority
		? new Promise<void>((resolve) => { releaseInitialAuthority = resolve; })
		: Promise.resolve();
	const project = { id: 'project-1', revision: 7, title: 'Album' };
	const projectGeneration = 1;
	const calls = {
		list: 0, cancelExport: 0, complete: 0, executions: 0, unsubscribe: 0,
		releases: [] as string[], cancelJobs: [] as string[],
		openProjectBindings: [] as Array<string | null>,
		settledProjectBindings: [] as Array<string | null>,
	};
	const bridge = {
		selectDestination: async () => ({ grantId: 'cd'.repeat(24) }),
		reauthorizeDestination: async ({ grantId }: { grantId: string }) => ({ grantId }),
		currentProjectIdentity: async ({ projectId }: { projectId: string | null }) => {
			calls.openProjectBindings.push(projectId);
			if (projectId === null && authorityClearFailure) {
				const failure = authorityClearFailure;
				authorityClearFailure = null;
				throw failure;
			}
			if (projectId !== null) await initialAuthority;
			calls.settledProjectBindings.push(projectId);
			return projectId === null ? null : PROJECT_IDENTITY;
		},
		enqueueBatch: async () => entries,
		list: async () => {
			calls.list += 1;
			return { entries, paused: false, nextCursor: null };
		},
		events: async () => ({ events: [], nextSequence: 0, hasMore: false }),
		pause: async () => undefined,
		resume: async () => undefined,
		reorder: async () => undefined,
		cancel: async ({ jobId }: { jobId: string }) => {
			calls.cancelJobs.push(jobId);
			entries = entries.map((entry) => entry.jobId === jobId
				? { ...entry, state: 'cancelled' as const } : entry);
		},
		retry: async ({ jobId }: { jobId: string }) => {
			if (jobId !== JOB_ID) throw new Error('row already changed');
			entries = entries.map(entry => entry.jobId === jobId ? { ...entry, state: 'queued' } : entry);
		},
	};
	const workerTransport = {
		claimNext: async ({ jobId }: { jobId: string }) => {
			if (jobId !== JOB_ID) return null;
			entries = entries.map((entry) => ({ ...entry, state: 'running' as const }));
			return {
				jobId: JOB_ID, claimId: CLAIM_ID, plan: PLAN,
				progress: async (value: number) => {
					if (value !== options.deferProgress) return;
					signalProgressStarted();
					await initialProgress;
				},
				beginWrite: async () => ({ writeId: '33'.repeat(24), chunkSize: 4 * 1024 * 1024 }),
				writeChunk: async () => ({ nextOffset: 0 }),
				patchFinalPrefix: async () => ({ byteLength: 0 }),
				finishWrite: async () => ({ byteLength: 0 }),
				abortWrite: async () => undefined,
				complete: async () => { calls.complete += 1; },
				fail: async () => undefined,
				release: async () => {
					calls.releases.push(CLAIM_ID);
					entries = entries.map((entry) => ({ ...entry, state: 'queued' as const }));
					signalReleased?.();
				},
			};
		},
	};
	return {
		calls,
		backgroundFailure,
		executing,
		failNextAuthorityClear: () => {
			authorityClearFailure = new Error('planned authority-clear failure');
		},
		project,
		progressStarted,
		publish: () => listener?.(),
		releaseCancellation,
		releaseInitialAuthority,
		releaseInitialProgress,
		released,
		setEntries: (next: readonly SoundscaperPersistentDeliverySummary[]) => { entries = [...next]; },
		setSaved: (next: boolean) => { saved = next; },
		stopExecution: () => { rejectExecution?.(new DOMException('Stopped', 'AbortError')); },
		runtime: {
			bridge,
			workerTransport,
			getProject: () => project,
			getSaveState: () => saved ? 'saved' : 'dirty',
			captureProjectGeneration: () => Object.freeze({ generation: projectGeneration, projectId: project.id }),
			assertProjectGeneration: (token: unknown) => {
				const observed = token as Readonly<{ generation: number; projectId: string }>;
				if (observed.generation !== projectGeneration || observed.projectId !== project.id) {
					throw new Error('Project generation changed.');
				}
			},
			exportService: {
				persistentAudioDeliveryAvailable: () => true,
				whenPersistentAudioDeliveryAvailable: async () => undefined,
				derivePersistentAudioDeliveryPlan: async () => ({ settings: SETTINGS, exportPlan: EXPORT_PLAN }),
				executePersistentAudioDeliveryPlan: async () => {
					calls.executions += 1;
					if (options.deferProgress !== undefined) return { fileName: 'mix.flac', size: 4 };
					signalExecuting?.();
					return new Promise((_, reject) => { rejectExecution = reject; });
				},
			},
			deliveryReport: () => deliveryReport(),
			cancelExport: async () => {
				calls.cancelExport += 1;
				await cancellation;
				rejectExecution?.(new DOMException('Project changed.', 'AbortError'));
			},
			publishDocumentSnapshot: () => listener?.(),
			onBackgroundError: () => { signalBackgroundFailure?.(); },
			subscribe: (next: () => void) => {
				listener = next;
				return () => { calls.unsubscribe += 1; listener = null; };
			},
		},
	};
}

function queuedEntry(): SoundscaperPersistentDeliverySummary {
	return Object.freeze({
		jobId: JOB_ID, label: 'FLAC', state: 'queued', attempt: 0, progress: null,
		lastFailureCode: null, projectIdentity: PROJECT_IDENTITY, planFingerprint: PLAN_SHA,
		destinationGrantId: 'cd'.repeat(24), batchId: 'batch-1', report: null, result: null,
		batchMember: {
			memberId: 'member-1', label: 'FLAC', presetId: 'preset-flac',
			target: { kind: 'project' as const }, mode: 'mix' as const, settings: SETTINGS,
		},
	});
}

function deliveryReport(): DeliveryReport {
	return Object.freeze({
		schemaVersion: 1, format: 'delivery', direction: 'export',
		subject: {
			format: 'flac', container: 'flac', codec: 'flac', sampleRate: 48_000,
			channelCount: 2, lossless: true,
		},
		items: [Object.freeze({
			code: 'audio', severity: 'info' as const, disposition: 'preserved' as const,
			scope: Object.freeze({ kind: 'mix' }), data: Object.freeze({}),
		})],
		counts: { preserved: 1, converted: 0, missing: 0, omitted: 0 },
	});
}

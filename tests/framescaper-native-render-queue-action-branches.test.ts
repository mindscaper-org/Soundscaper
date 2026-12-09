/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import { createNativeMediaCapabilitySnapshotV1 } from '../src/common/editor/native-media-capability-snapshot.ts';
import {
	framescaperNativeProjectActionRuntimeFor,
	runFramescaperNativeCarrierRegeneration,
} from '../src/common/editor/ui/framescaper-native-project-actions.ts';
import {
	FRAMESCAPER_NATIVE_MEDIA_PROJECT_RUNTIME_PROFILE as PROFILE,
} from '../src/framescaper/editor-domain-runtime-profile.ts';
import {
	FRAMESCAPER_NATIVE_MEDIA_RENDER_QUEUE_RESERVATIONS as RESERVATIONS,
	bindFramescaperNativeRenderQueueActionNativeMedia as bindRuntime,
	createFramescaperNativeRenderQueueActionRuntimeNativeMedia as createRuntime,
} from '../src/framescaper/editor-native-render-queue-action.ts';
import { GRANT, STAGE, JOB, SHA, CONTENT, QUEUE_ENTRY, carrierFreeProject, silentCarrierProject, audioCarrierProject,
	destination, projection, pausedRow, liveServices, producer, owner, install, replace, enqueue, type Data,
} from './helpers/framescaper-native-render-queue-fixture.ts';

function aggregate(first: RegExp, second: RegExp): (error: unknown) => boolean {
	return (error: unknown) => {
		assert.ok(error instanceof AggregateError, 'a failed cleanup must aggregate both causes');
		assert.match(String((error.errors[0] as Error).message), first);
		assert.match(String((error.errors[1] as Error).message), second);
		return true;
	};
}

test('binding the render queue action registers it as the owner runtime', () => {
	const controller = owner(carrierFreeProject());
	const runtime = bindRuntime(PROFILE, controller as never);

	assert.equal(framescaperNativeProjectActionRuntimeFor(controller), runtime);
	assert.deepEqual(runtime.surfaces, ['render-queue-enqueue']);
});

test('every disabled native-media condition refuses the queue before a root is chosen', async (context) => {
	const disabled: readonly Data[] = [
		{ snapshot: async () => projection([], { runtimeAvailable: false }) },
		{ snapshot: async () => projection([], { nativeMediaEnabled: false }) },
		{ preferences: async () => ({
			nativeMediaEnabled: false, hardwareDecodeEnabled: false,
			hardwareEncodeEnabled: false, ofxConsentEnabled: false,
		}) },
		{ capabilities: async () => createNativeMediaCapabilitySnapshotV1({
			masterEnabled: true, entries: [{ ...QUEUE_ENTRY, userEnabled: false }],
		} as never) },
		{ capabilities: undefined },
	];
	for (const overrides of disabled) {
		let selected = 0;
		install(context, liveServices({ ...overrides, selectRoot: async () => { selected += 1; return null; } }));
		const runtime = createRuntime(PROFILE, owner(carrierFreeProject()) as never);

		await assert.rejects(() => enqueue(runtime), /render queue is unavailable or not enabled/u);
		assert.equal(selected, 0, 'a refused capability must never open the native picker');
	}
});

test('a carrier-free encoded delivery enqueues one exact stageless V14 job', async (context) => {
	const project = carrierFreeProject();
	let recorded: Data | null = null;
	install(context, liveServices({ enqueue: async (row: Data) => { recorded = row; return {}; } }));
	const runtime = createRuntime(PROFILE, owner(project) as never);

	await enqueue(runtime);

	const request = recorded as unknown as Data;
	assert.ok(request, 'the exact carrier-free job must reach the desktop bridge');
	assert.match(String(request.planFingerprint), /^[a-f0-9]{64}$/u);
	assert.equal((JSON.parse(String(request.planPayload)) as Data).version, 14);
	const { planFingerprint: _fingerprint, planPayload: _payload, ...rest } = request;
	assert.deepEqual(rest, {
		schemaFamily: 'framescaper', schemaVersion: 1, taskKind: 'encoded-export',
		planVersion: 14, derivedInputStageId: null,
		projectId: project.id, projectRevision: project.revision,
		inputFingerprints: [{ sourceId: 'video-source', sha256: CONTENT }],
		rootGrantId: GRANT, relativeDestination: destination(project),
		reservations: { ...RESERVATIONS, scratchBytes: 0 },
		recoveryClass: 'atomic-restart',
	});
});

test('queuing an exact V14 delivery reuses the bytes already fingerprinted at each admission', async (context) => {
	const project = carrierFreeProject();
	const stringify = JSON.stringify;
	let nodeListKeysWritten = 0;
	context.mock.method(JSON, 'stringify', (...args: Parameters<typeof JSON.stringify>) => {
		if (args[0] === 'nodes') nodeListKeysWritten += 1;
		return stringify(...args);
	});
	let request: Data | undefined;
	install(context, liveServices({ enqueue: async (row: Data) => { request = row; return {}; } }));
	const runtime = createRuntime(PROFILE, owner(project) as never);

	await enqueue(runtime);

	assert.ok(request);
	assert.equal(request.relativeDestination, destination(project));
	assert.equal(typeof request.planPayload, 'string');
	const payload = request.planPayload as string;
	assert.equal(request.planFingerprint, createHash('sha256').update(payload).digest('hex'));
	assert.equal(JSON.parse(payload).version, 14);
	assert.equal(nodeListKeysWritten, 15, 'all admitted queue steps reuse their canonical payload');
});

test('an image-sequence delivery names its rate and format in the queued destination', async (context) => {
	const project = carrierFreeProject();
	let recorded: Data | null = null;
	install(context, liveServices({ enqueue: async (row: Data) => { recorded = row; return {}; } }));
	const runtime = createRuntime(PROFILE, owner(project) as never);

	await enqueue(runtime, { kind: 'image-sequence', format: 'tiff', frameRate: { num: 10, den: 1 }, preserveAlpha: true });

	const request = recorded as unknown as Data;
	assert.equal(request.taskKind, 'image-sequence-export');
	assert.equal(request.relativeDestination, destination(project, '-10-1-tiff'));
	assert.equal(request.recoveryClass, 'atomic-restart', 'the V14 route restarts from zero');
});

test('a revoked or unrevalidated destination root is refused as unauthorized', async (context) => {
	for (const overrides of [
		{ selectRoot: async () => ({ grantId: GRANT, displayName: 'Exports', revoked: true }) },
		{ revalidateRoot: async () => false },
	]) {
		let enqueued = 0;
		install(context, liveServices({ ...overrides, enqueue: async () => { enqueued += 1; return {}; } }));
		const runtime = createRuntime(PROFILE, owner(carrierFreeProject()) as never);

		await assert.rejects(() => enqueue(runtime), /destination root is not authorized/u);
		assert.equal(enqueued, 0);
	}
});

test('a desktop bridge replaced during root selection abandons the admission', async (context) => {
	const project = carrierFreeProject();
	let enqueued = 0;
	install(context, liveServices({
		selectRoot: async () => {
			replace(liveServices({ enqueue: async () => { enqueued += 1; return {}; } }));
			return { grantId: GRANT, displayName: 'Exports', revoked: false };
		},
		enqueue: async () => { enqueued += 1; return {}; },
	}));
	const runtime = createRuntime(PROFILE, owner(project) as never);

	await assert.rejects(() => enqueue(runtime), /bridge changed during root selection/u);
	assert.equal(enqueued, 0);
});

test('a project edited during root selection refuses the stale queue admission', async (context) => {
	const controller = owner(carrierFreeProject());
	install(context, liveServices({
		selectRoot: async () => {
			controller.project = silentCarrierProject();
			return { grantId: GRANT, displayName: 'Exports', revoked: false };
		},
	}));
	const runtime = createRuntime(PROFILE, controller as never);

	await assert.rejects(() => enqueue(runtime), /project changed during queue admission/u);
});

test('a project edited while its carrier is staged abandons the staged carrier', async (context) => {
	const controller = owner(silentCarrierProject(), producer());
	const abandoned: string[] = [];
	let enqueued = 0;
	install(context, liveServices({
		stageLiveRenderInputs: async (request: Data) => {
			controller.project = carrierFreeProject();
			return { stageId: STAGE, carrierByteLength: request.carrierByteLength, scratchByteLength: 4 };
		},
		abandonRenderInputs: async (request: Data) => { abandoned.push(String(request.stageId)); return true; },
		enqueue: async () => { enqueued += 1; return {}; },
	}));
	const runtime = createRuntime(PROFILE, controller as never);

	await assert.rejects(() => enqueue(runtime), /changed while its carrier was staged/u);
	assert.deepEqual(abandoned, [STAGE]);
	assert.equal(enqueued, 0);
});

test('opening the same saved project during staging retires the previous activation', async (context) => {
	const project = silentCarrierProject();
	const projectId = String(project.id);
	let generation = 1;
	const controller = { ...owner(project, producer()), captureProjectGeneration: () => ({ generation, projectId }) };
	const abandoned: string[] = [];
	let enqueued = 0;
	install(context, liveServices({
		stageLiveRenderInputs: async (request: Data) => {
			generation += 1;
			return { stageId: STAGE, carrierByteLength: request.carrierByteLength, scratchByteLength: 4 };
		},
		abandonRenderInputs: async (request: Data) => { abandoned.push(String(request.stageId)); return true; },
		enqueue: async () => { enqueued += 1; return {}; },
	}));

	await assert.rejects(() => enqueue(createRuntime(PROFILE, controller as never)), /changed while its carrier was staged/u);
	assert.deepEqual(abandoned, [STAGE]);
	assert.equal(enqueued, 0);
});

test('a carrier-requiring plan without a live authority refuses before staging', async (context) => {
	const noPorts = liveServices({ writeLiveRenderInput: undefined });
	for (const [bridge, controller] of [
		[liveServices(), owner(silentCarrierProject())],
		[noPorts, owner(silentCarrierProject(), producer())],
	] as const) {
		let staged = 0;
		install(context, { ...bridge, stageLiveRenderInputs: async () => { staged += 1; return {}; } });
		const runtime = createRuntime(PROFILE, controller as never);

		await assert.rejects(() => enqueue(runtime), /live evaluated-carrier authority is unavailable/u);
		assert.equal(staged, 0);
	}
});

test('a stage request that fails before acknowledging a stage abandons nothing', async (context) => {
	let abandons = 0;
	install(context, liveServices({
		stageLiveRenderInputs: async () => { throw new RangeError('main refused the stage.'); },
		abandonRenderInputs: async () => { abandons += 1; return true; },
	}));
	const runtime = createRuntime(PROFILE, owner(silentCarrierProject(), producer()) as never);

	await assert.rejects(() => enqueue(runtime), /main refused the stage/u);
	assert.equal(abandons, 0, 'an unacknowledged stage has nothing to abandon');
});

test('a silent plan refuses a carrier that offers an audio role', async (context) => {
	install(context, liveServices());
	const runtime = createRuntime(PROFILE, owner(silentCarrierProject(), producer({
		audio: { role: 'staged-audio-mix', byteLength: 1, stream: async () => ({ byteLength: 1, sha256: SHA }) },
	})) as never);

	await assert.rejects(() => enqueue(runtime), /silent selected nativeMedia carrier returned audio/u);
});

test('an audio plan refuses a carrier whose audio role is not the staged mix', async (context) => {
	install(context, liveServices());
	const runtime = createRuntime(PROFILE, owner(audioCarrierProject(), producer({
		audio: { role: 'staged-audio', byteLength: 1, stream: async () => ({ byteLength: 1, sha256: SHA }) },
	})) as never);

	await assert.rejects(() => enqueue(runtime), /live audio authority is invalid/u);
});

test('a stage acknowledgement that cannot be abandoned reports both failures together', async (context) => {
	install(context, liveServices({
		stageLiveRenderInputs: async () => ({ stageId: STAGE, carrierByteLength: 1, scratchByteLength: 0 }),
		abandonRenderInputs: async () => false,
	}));
	const runtime = createRuntime(PROFILE, owner(silentCarrierProject(), producer()) as never);

	await assert.rejects(
		() => enqueue(runtime),
		aggregate(/stage changed its exact admission/u, /stage abandonment was not acknowledged/u),
	);
});

test('a carrier that fails mid-production cancels the job it was queued for', async (context) => {
	const cases: readonly (readonly [Data, Data, RegExp])[] = [
		[
			{ writeLiveRenderInput: async (row: Data) => ({ sequence: Number(row.sequence) + 1, receivedBytes: 1 }) },
			{},
			/sink changed its live acknowledgement/u,
		],
		[{}, { carrierByteLength: 2 }, /changed its reserved length or trailer/u],
	];
	for (const [ports, carrier, message] of cases) {
		const controls: Data[] = [];
		install(context, liveServices({
			...ports, control: async (request: Data) => { controls.push(request); return undefined; },
		}));
		const runtime = createRuntime(PROFILE, owner(silentCarrierProject(), producer(carrier)) as never);

		await assert.rejects(() => enqueue(runtime), message);
		assert.deepEqual(controls, [{ jobId: STAGE, action: 'cancel' }]);
	}
});

test('a completed carrier whose identity changed fails and reports an uncancellable job', async (context) => {
	install(context, liveServices({
		completeLiveRenderInput: async (request: Data) => ({ byteLength: request.byteLength, sha256: '2'.repeat(64) }),
		control: async () => { throw new Error('the queue refused the cancellation.'); },
	}));
	const runtime = createRuntime(PROFILE, owner(silentCarrierProject(), producer()) as never);

	await assert.rejects(() => enqueue(runtime), aggregate(
		/changed the completed evaluated-rgba-frame-pack identity/u,
		/refused the cancellation/u,
	));
});

test('a live bridge that loses its write port before production refuses to stream', async (context) => {
	const bridge: Data = liveServices({});
	bridge.enqueue = async () => { delete bridge.writeLiveRenderInput; return {}; };
	install(context, bridge);
	const runtime = createRuntime(PROFILE, owner(silentCarrierProject(), producer()) as never);

	await assert.rejects(() => enqueue(runtime), /live carrier bridge ended before production/u);
});

test('two paused carrier jobs for one destination refuse an ambiguous recovery', async (context) => {
	const project = carrierFreeProject();
	install(context, liveServices({
		snapshot: async () => projection([pausedRow(project), pausedRow(project, { jobId: 'd'.repeat(40) })]),
	}));
	const runtime = createRuntime(PROFILE, owner(project) as never);

	await assert.rejects(() => enqueue(runtime), /ambiguous paused carrier jobs/u);
});

test('carrier regeneration refuses a queue row that is not an awaiting paused job', async (context) => {
	const project = carrierFreeProject();
	for (const overrides of [
		{ jobId: 'd'.repeat(40) },
		{ state: 'queued' },
		{ lastFailureCode: 'decode-failed' },
		{ projectId: 'other-project' },
	]) {
		install(context, liveServices({ snapshot: async () => projection([pausedRow(project, overrides)]) }));
		const runtime = createRuntime(PROFILE, owner(project) as never);

		await assert.rejects(
			() => runFramescaperNativeCarrierRegeneration(runtime, JOB),
			/no longer matches its exact paused queue job/u,
		);
	}
});

test('carrier regeneration refuses a paused job it cannot restore to an exact delivery', async (context) => {
	const project = carrierFreeProject();
	const cases: readonly (readonly [Data, RegExp])[] = [
		[
			{ taskKind: 'proxy-generation', relativeDestination: 'proxies/framescaper.mov' },
			/unsupported queue task/u,
		],
		[
			{ taskKind: 'image-sequence-export', relativeDestination: destination(project, '-broken') },
			/lost its exact delivery intent/u,
		],
		[{ relativeDestination: 'renders/stale.mov' }, /regeneration destination is stale/u],
	];
	for (const [overrides, message] of cases) {
		install(context, liveServices({ snapshot: async () => projection([pausedRow(project, overrides)]) }));
		const runtime = createRuntime(PROFILE, owner(project) as never);

		await assert.rejects(() => runFramescaperNativeCarrierRegeneration(runtime, JOB), message);
	}
});

test('carrier regeneration refuses once its paused job leaves the queue before admission', async (context) => {
	const project = carrierFreeProject();
	let snapshots = 0;
	install(context, liveServices({
		snapshot: async () => {
			snapshots += 1;
			return projection(snapshots === 1 ? [pausedRow(project)] : []);
		},
	}));
	const runtime = createRuntime(PROFILE, owner(project) as never);

	await assert.rejects(
		() => runFramescaperNativeCarrierRegeneration(runtime, JOB),
		/no longer matches its exact paused queue job/u,
	);
	assert.equal(snapshots, 2, 'the refusal must come from the admission, not the recovery lookup');
});

test('carrier regeneration recovers an image-sequence delivery from its paused destination', async (context) => {
	const project = carrierFreeProject();
	const target = destination(project, '-10-1-openexr');
	let recorded: Data | null = null;
	install(context, liveServices({
		snapshot: async () => projection([pausedRow(project, {
			taskKind: 'image-sequence-export', relativeDestination: target,
		})]),
		enqueue: async (row: Data) => { recorded = row; return {}; },
	}));
	const runtime = createRuntime(PROFILE, owner(project) as never);

	await runFramescaperNativeCarrierRegeneration(runtime, JOB);

	const request = recorded as unknown as Data;
	assert.equal(request.taskKind, 'image-sequence-export');
	assert.equal(request.relativeDestination, target);
	assert.equal(request.derivedInputStageId, null);
});

test('carrier regeneration stages its replacement carrier against the paused job', async (context) => {
	const project = silentCarrierProject();
	let staged: Data | null = null;
	let recorded: Data | null = null;
	install(context, liveServices({
		snapshot: async () => projection([pausedRow(project)]),
		stageLiveRenderInputs: async (row: Data) => {
			staged = row;
			return { stageId: STAGE, carrierByteLength: row.carrierByteLength, scratchByteLength: 4 };
		},
		enqueue: async (row: Data) => { recorded = row; return {}; },
	}));
	const runtime = createRuntime(PROFILE, owner(project, producer()) as never);

	await runFramescaperNativeCarrierRegeneration(runtime, JOB);

	const stage = staged as unknown as Data;
	const request = recorded as unknown as Data;
	assert.equal(stage.restartJobId, JOB, 'the stage must claim the job it regenerates');
	assert.deepEqual(stage.inputFingerprints, [{ sourceId: 'video-source', sha256: CONTENT }]);
	assert.equal(request.derivedInputStageId, STAGE);
	assert.equal(request.relativeDestination, destination(project));
	assert.equal((request.reservations as Data).scratchBytes, 4);
});

test('a rejected admission releases the serialized action for the next request', async (context) => {
	let selections = 0;
	install(context, liveServices({
		selectRoot: async () => {
			selections += 1;
			return selections === 1 ? { grantId: 'nope', displayName: 'Exports', revoked: false } : null;
		},
	}));
	const runtime = createRuntime(PROFILE, owner(carrierFreeProject()) as never);

	const first = enqueue(runtime);
	const second = enqueue(runtime);

	await assert.rejects(() => first, /destination root projection is invalid/u);
	await assert.doesNotReject(() => second);
	assert.equal(selections, 2);
});

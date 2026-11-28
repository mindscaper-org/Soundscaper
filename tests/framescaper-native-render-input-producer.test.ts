/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import type {
	ProductNativeRenderInputOperation,
} from '../src/common/editor/controller/composition/product-native-render-input-authority.ts';
import {
	acquireVideoExportTimingIndexes,
	type VideoExportTimingIndexLease,
} from '../src/common/editor/controller/export/video-export-timing.ts';
import {
	canonicalizeNativeMediaPlan,
	fingerprintNativeMediaPlan,
	NativeMediaPlanViolationError,
} from '../src/common/editor/native-media-plan-canonical-form.ts';
import { nativeRgbaFramePackV1ByteLength } from '../src/common/editor/native-rgba-frame-pack-v1-contract.ts';
import { inspectWavLayout } from '../src/common/editor/wav.js';
import {
	FRAMESCAPER_NATIVE_MEDIA_PROJECT_RUNTIME_PROFILE as PROFILE,
} from '../src/framescaper/editor-domain-runtime-profile.ts';
import {
	createFramescaperNativeRenderPlanAuthorityNativeMedia,
} from '../src/framescaper/editor-native-render-plan-authority.ts';
import {
	FRAMESCAPER_NATIVE_RENDER_INPUT_PRODUCER_DEPENDENCIES_NATIVE_MEDIA as DEFAULTS,
	createFramescaperNativeCarrierFrameSourceNativeMedia as createFrameSource,
	resolveFramescaperNativeRenderInputProducerDependenciesNativeMedia as resolveDependencies,
	streamFramescaperNativeRenderCarrierNativeMedia as streamCarrier,
	type FramescaperNativeRenderInputProducerAuthorityNativeMedia as ProducerAuthority,
	type FramescaperNativeRenderInputProducerDependenciesNativeMedia as Dependencies,
	type FramescaperNativeRenderInputRequestNativeMedia as InputRequest,
	type NativeRenderInputStoreNativeMedia as Store,
} from '../src/framescaper/editor-native-render-input-producer.ts';
import {
	createFramescaperNativeRenderInputStreamProducerNativeMedia as createProducer,
} from '../src/framescaper/editor-native-render-input-stream-core.ts';
import {
	framescaperProjectFinishingFoundationShapeNativeMedia as foundationShape,
} from '../src/framescaper/editor-project-native-media-foundation.ts';
import {
	createFramescaperProjectNativeMedia,
	type FramescaperProjectNativeMedia,
} from '../src/framescaper/editor-project-native-media.ts';
import {
	createFramescaperProjectUnifiedExactRenderPlanNativeMedia,
} from '../src/framescaper/editor-project-unified-render-plan-native-media.ts';
import { framescaperV20Options } from './helpers/framescaper-model-fixture.ts';

type Data = Record<string, unknown>;

/** One 2x2, single-frame video project: the smallest plan the V14 authority mints. */
function projectOptions(includeAudio: boolean): Data {
	const options = framescaperV20Options();
	options.sources = (options.sources as Data[]).filter(({ kind }) => kind === 'video' || includeAudio)
		.map((source) => source.kind !== 'video' ? source : ({
			...source, width: 2, height: 2, sourceFrameCount: 1, frameRate: { num: 1, den: 1 },
			timingDecision: { mode: 'conform-cfr-at-ingest', rate: { num: 1, den: 1 } },
		}));
	options.clips = (options.clips as Data[]).filter(({ kind }) => kind === 'video' || includeAudio)
		.map((clip) => clip.kind !== 'video' ? clip : ({ ...clip, sequenceFrameCount: 1, sourceFrameCount: 1 }));
	options.projectBin = {
		clips: (options.projectBin as { clips: Data[] }).clips
			.map((clip) => ({ ...clip, sequenceFrameCount: 1, sourceFrameCount: 1 })),
	};
	const tracks = (options.tracks as Data[]).filter(({ type }) => type === 'video' || includeAudio);
	options.tracks = tracks;
	options.sequences = [{ id: 'main-sequence', rate: { num: 1, den: 1 }, trackIds: tracks.map(({ id }) => id) }];
	return options;
}

function fixture(mutate: (options: Data) => void = () => undefined, includeAudio = false) {
	const options = projectOptions(includeAudio);
	mutate(options);
	const project = createFramescaperProjectNativeMedia(PROFILE, options);
	const plan = createFramescaperProjectUnifiedExactRenderPlanNativeMedia(
		PROFILE, project, createFramescaperNativeRenderPlanAuthorityNativeMedia(project),
	);
	const request: InputRequest = Object.freeze({
		planPayload: canonicalizeNativeMediaPlan(plan),
		planFingerprint: fingerprintNativeMediaPlan(plan).sha256,
		projectId: String(project.id),
		projectRevision: Number(project.revision),
	});
	return { project, plan, request };
}

function movedFixture() {
	return fixture((options) => {
		(options.clips as Data[])[0]!.sequenceFrameCount = 2;
		(options.sources as Data[])[0]!.sourceFrameCount = 2;
	});
}

function store(load: Store['loadMediaAsset'] = async () => null): Store {
	return Object.freeze({ loadMediaAsset: load });
}

function operationDouble(project: FramescaperProjectNativeMedia, finish: () => void = () => undefined) {
	const controller = new AbortController();
	const calls = { finish: 0 };
	const operation: ProductNativeRenderInputOperation = Object.freeze({
		project: project as unknown as Readonly<Data>,
		signal: controller.signal,
		assertCurrent: () => undefined,
		renderAudio: async () => null,
		finish() { calls.finish += 1; finish(); },
	});
	return { operation, controller, calls };
}

function authorityDouble(operation: ProductNativeRenderInputOperation) {
	const calls = { begin: 0 };
	return { calls, value: Object.freeze({
		authority: Object.freeze({ begin() { calls.begin += 1; return operation; } }),
		store: store(),
	}) as ProducerAuthority };
}

/** The render ports reserved until the admitted stream starts. */
function unusedPorts(): Dependencies {
	const refuse = (name: string) => () => { throw new Error(`${name} is not reached by this test.`); };
	return {
		acquireTiming: refuse('timing') as unknown as Dependencies['acquireTiming'],
		createCanvas: refuse('canvas') as unknown as Dependencies['createCanvas'],
		createResolver: refuse('resolver') as unknown as Dependencies['createResolver'],
		createRenderer: refuse('renderer') as unknown as Dependencies['createRenderer'],
	};
}

function producerFor(
	project: FramescaperProjectNativeMedia,
	overrides: Partial<Dependencies> = {},
	finish: () => void = () => undefined,
) {
	const double = operationDouble(project, finish);
	const authority = authorityDouble(double.operation);
	return {
		double, authority,
		produce: createProducer(PROFILE, authority.value, {
			...unusedPorts(),
			...overrides,
		}),
	};
}

function leasedTiming(release: (lease: VideoExportTimingIndexLease) => void): Dependencies['acquireTiming'] {
	return (async (...args: Parameters<typeof acquireVideoExportTimingIndexes>) => {
		const lease = await acquireVideoExportTimingIndexes(...args);
		return Object.freeze({ ...lease, release: () => release(lease) }) as VideoExportTimingIndexLease;
	}) as Dependencies['acquireTiming'];
}

test('complete streaming dependencies resolve to a frozen record', () => {
	const ports = unusedPorts();

	const resolved = resolveDependencies(ports);

	assert.equal(Object.isFrozen(resolved), true);
	assert.equal(resolved.acquireTiming, ports.acquireTiming);
	assert.equal(resolved.createCanvas, ports.createCanvas);
	assert.equal(resolved.createImageSequenceResolver, undefined);
});

test('supplied native image dependencies survive dependency resolution unreplaced', () => {
	const createImageSequenceResolver = DEFAULTS.createImageSequenceResolver;
	const resolveNativeBridge = () => null;

	const resolved = resolveDependencies({ ...unusedPorts(), createImageSequenceResolver, resolveNativeBridge });

	assert.equal(resolved.createImageSequenceResolver, createImageSequenceResolver);
	assert.equal(resolved.resolveNativeBridge, resolveNativeBridge);
});

test('the default dependency bundle refuses a host without a document and uses one when present', (t: TestContext) => {
	const scope = globalThis as unknown as Data;
	const previous = scope.document;
	t.after(() => {
		if (previous === undefined) delete scope.document;
		else scope.document = previous;
	});

	delete scope.document;
	assert.throws(() => DEFAULTS.createCanvas(), /requires a browser canvas/u);
	scope.document = { createElement: 'not-a-function' };
	assert.throws(() => DEFAULTS.createCanvas(), /requires a browser canvas/u);

	const created: string[] = [];
	scope.document = {
		createElement(tag: string) { created.push(tag); return { width: 0, height: 0 }; },
	};
	assert.deepEqual(DEFAULTS.createCanvas(), { width: 0, height: 0 });
	assert.deepEqual(created, ['canvas']);
});

test('a plan with audio reserves the exact picture pack and staged float WAV mix', async () => {
	const { project, plan, request } = fixture(() => undefined, true);
	const { produce, double, authority } = producerFor(project);

	const input = await produce(request);
	assert.equal(plan.output.includeAudio, true);
	assert.equal(Object.isFrozen(input), true);
	assert.equal(input.carrierByteLength, nativeRgbaFramePackV1ByteLength({
		width: plan.output.canvas.width, height: plan.output.canvas.height, frameCount: plan.output.frameCount,
	}));
	assert.ok(input.audio);
	assert.equal(Object.isFrozen(input.audio), true);
	assert.equal(input.audio.role, 'staged-audio-mix');
	assert.equal(input.audio.byteLength, inspectWavLayout({
		sampleRate: 48_000, channelCount: 2, totalFrames: 48_000, bitDepth: 32, float: true,
	}).byteLength);
	assert.equal(authority.calls.begin, 1);
	assert.equal(double.calls.finish, 1);
});

test('a plan without audio reserves only the evaluated picture pack', async () => {
	const { project, plan, request } = fixture();
	const { produce, double } = producerFor(project);

	const input = await produce(request);

	assert.equal(input.audio, null);
	assert.equal(input.carrierByteLength, nativeRgbaFramePackV1ByteLength({
		width: plan.output.canvas.width, height: plan.output.canvas.height, frameCount: plan.output.frameCount,
	}));
	assert.equal(double.calls.finish, 1);
});

test('an invalid render-input request is refused before any authority operation begins', async () => {
	const { project, request } = fixture();
	const { produce, double, authority } = producerFor(project);

	await assert.rejects(
		() => produce({ ...request, projectRevision: -1 } as InputRequest),
		(error: unknown) => error instanceof TypeError && /request is invalid/u.test(String(error)),
	);
	assert.equal(authority.calls.begin, 0);
	assert.equal(double.calls.finish, 0);
});

test('a request whose revision has moved on refuses the render and still finishes the operation', async () => {
	const { project, request } = fixture();
	const { produce, double } = producerFor(project);

	await assert.rejects(
		() => produce({ ...request, projectRevision: request.projectRevision + 1 }),
		/render request is stale/u,
	);
	assert.equal(double.calls.finish, 1);
});

test('a plan payload that is not JSON, not a V14 plan or not canonical is refused', async () => {
	const { project, request } = fixture();
	const { produce, double } = producerFor(project);

	await assert.rejects(
		() => produce({ ...request, planPayload: 'not json' }),
		(error: unknown) => error instanceof TypeError && /render plan is not JSON/u.test(String(error)),
	);
	await assert.rejects(
		() => produce({ ...request, planPayload: '{"version":9}' }),
		(error: unknown) => error instanceof NativeMediaPlanViolationError
			&& error.code === 'unsupported-version',
	);
	await assert.rejects(
		() => produce({ ...request, planPayload: `${request.planPayload} ` }),
		/no exact V14 identity/u,
	);
	assert.equal(double.calls.finish, 3);
});

test('a plan minted for a different project no longer matches its current project authority', async () => {
	const authored = fixture();
	const { produce, double } = producerFor(movedFixture().project);

	await assert.rejects(() => produce(authored.request), /changed from its current project authority/u);
	assert.equal(double.calls.finish, 1);
});

test('cancellation preserves the abort reason before reservations and streaming', async () => {
	const { project, request } = fixture();
	const reason = new Error('the controller moved on');
	let carrierCalls = 0;
	const { produce, double } = producerFor(project, {
		async acquireTiming() { carrierCalls += 1; throw new Error('cancelled timing was reached'); },
	});
	const input = await produce(request);
	double.controller.abort(reason);
	await assert.rejects(() => input.stream({ write: () => undefined }), (error: unknown) => error === reason);
	await assert.rejects(() => produce(request), (error: unknown) => error === reason);
	assert.equal(carrierCalls, 0);
	assert.equal(double.calls.finish, 3);
});

test('a carrier failure is rethrown unchanged once the operation has been finished', async () => {
	const { project, request } = fixture();
	const failure = new Error('the renderer could not acquire its timing lease');
	const { produce, double, authority } = producerFor(project, {
		async acquireTiming(exportProject) {
			assert.notStrictEqual(exportProject, project);
			throw failure;
		},
	});

	const input = await produce(request);
	const sink = { write: () => undefined };
	await assert.rejects(() => input.stream(sink), (error: unknown) => error === failure);
	await assert.rejects(() => input.stream(sink), /one-shot/u);
	assert.equal(authority.calls.begin, 2);
	assert.equal(double.calls.finish, 2);
});

test('a cleanup failure on its own surfaces as the only render-input failure', async () => {
	const { project, request } = fixture();
	const cleanupFailure = new Error('the authority lease would not close');
	const { produce } = producerFor(project, {}, () => { throw cleanupFailure; });

	await assert.rejects(() => produce(request), (error: unknown) => error === cleanupFailure);
});

test('a carrier failure and a cleanup failure aggregate with the carrier failure as the cause', async () => {
	const { project, request } = fixture();
	const cleanupFailure = new Error('the authority lease would not close');
	const carrierFailure = new Error('the renderer could not acquire its timing lease');
	let finishes = 0;
	const { produce, double } = producerFor(project, {
		async acquireTiming() { throw carrierFailure; },
	}, () => { if (++finishes === 2) throw cleanupFailure; });

	const input = await produce(request);
	await assert.rejects(() => input.stream({ write: () => undefined }), (error: unknown) => {
		assert.ok(error instanceof AggregateError);
		assert.deepEqual(error.errors, [carrierFailure, cleanupFailure]);
		assert.equal(error.cause, carrierFailure);
		assert.match(error.message, /live carrier streaming and authority cleanup failed/u);
		return true;
	});
	assert.equal(double.calls.finish, 2);
});

test('the carrier frame source clocks the plan canvas across the requested sample range', () => {
	const { project, plan } = fixture();
	const exportProject = foundationShape(project) as unknown as Readonly<Data>;

	const source = createFrameSource({ plan, exportProject, startFrame: 0, endFrame: 48_000 });

	assert.equal(source.frameCount, 1);
	assert.equal(source.canvas.width, plan.output.canvas.width);
	assert.equal(source.canvas.height, plan.output.canvas.height);
	assert.deepEqual(source.canvas.frameRate, plan.output.frameRate);
	assert.equal(source.frame(0).index, 0);
	assert.throws(() => source.frame(1), RangeError);
	assert.throws(
		() => createFrameSource({ plan, exportProject, startFrame: 48_000, endFrame: 48_000 }),
		RangeError,
	);
});

test('a supplied presentation resolver is consulted for every carrier frame layer', () => {
	const { project, plan } = fixture();
	const consulted = new Error('presentation resolver reached');

	const source = createFrameSource({
		plan, exportProject: foundationShape(project) as unknown as Readonly<Data>,
		startFrame: 0, endFrame: 48_000,
		resolvePresentationDescriptor: () => { throw consulted; },
	});

	assert.throws(() => source.frame(0), (error: unknown) => error === consulted);
});

test('a carrier whose project no longer matches its plan is refused before any timing lease', async () => {
	const authored = fixture();
	const moved = movedFixture();
	const double = operationDouble(moved.project);
	let timingCalls = 0;

	await assert.rejects(
		() => streamCarrier(authored.plan, moved.project, store(), double.operation, {
			...unusedPorts(),
			acquireTiming: (async () => {
				timingCalls += 1; throw new Error('unreachable');
			}) as unknown as Dependencies['acquireTiming'],
		}, { write: () => undefined }),
		/exceed the exact inherited V13 Web carrier subset/u,
	);
	assert.equal(timingCalls, 0);
});

test('a video source the media store cannot supply refuses the carrier and releases its lease', async () => {
	const { project, plan } = fixture();
	const double = operationDouble(project);
	const requested: string[] = [];
	const released: string[] = [];
	const mediaStore = store(async (storageKey) => { requested.push(storageKey); return null; });

	await assert.rejects(
		() => streamCarrier(plan, project, mediaStore, double.operation, {
			...unusedPorts(),
			acquireTiming: leasedTiming((lease) => { released.push('released'); lease.release(); }),
		}, { write: () => undefined }),
		/Selected nativeMedia source video-source is unavailable/u,
	);
	assert.deepEqual(requested, ['video-source']);
	assert.deepEqual(released, ['released']);
});

test('a timing lease that will not release aggregates with the carrier failure it followed', async () => {
	const { project, plan } = fixture();
	const double = operationDouble(project);
	const releaseFailure = new Error('the timing lease would not release');

	await assert.rejects(
		() => streamCarrier(plan, project, store(), double.operation, {
			...unusedPorts(),
			acquireTiming: leasedTiming((lease) => { lease.release(); throw releaseFailure; }),
		}, { write: () => undefined }),
		(error: unknown) => {
			assert.ok(error instanceof AggregateError);
			assert.equal(error.errors.length, 2);
			assert.match(String(error.errors[0]), /is unavailable/u);
			assert.equal(error.errors[1], releaseFailure);
			assert.match(error.message, /carrier execution and cleanup did not both complete/u);
			return true;
		},
	);
});

test('a carrier source body that is missing, empty or not a Blob is refused alike', async () => {
	const { project, plan } = fixture();
	const bodies: readonly unknown[] = [null, new Blob([]), { size: 8 }];
	for (const body of bodies) {
		const double = operationDouble(project);
		await assert.rejects(
			() => streamCarrier(plan, project, store(async () => body as never), double.operation, {
				...unusedPorts(), acquireTiming: acquireVideoExportTimingIndexes,
			}, { write: () => undefined }),
			/Selected nativeMedia source video-source is unavailable/u,
			`${String(body)} must be refused`,
		);
	}
});

/*
 * Regression: the acquired timing lease carries an authenticated timing map,
 * which is deliberately not a `Map`, and the presentation authority admits its
 * timing only through `instanceof Map`. Handing the lease's map straight over
 * refused every keyed carrier render before it read a frame.
 */
test('a keyed carrier gets its authenticated timing past the presentation authority', async () => {
	const { project, plan } = fixture();
	const double = operationDouble(project);
	const body = new Blob([Uint8Array.of(9, 9, 9, 9)]);

	await assert.rejects(
		() => streamCarrier(plan, project, store(async () => body), double.operation, {
			...unusedPorts(), acquireTiming: acquireVideoExportTimingIndexes,
		}, { write: () => undefined }),
		(error: unknown) => {
			assert.doesNotMatch(
				String(error instanceof AggregateError ? error.errors[0] : error),
				/presentation timing must be a ReadonlyMap/u,
				'the authority must accept the timing the lease actually carries',
			);
			return true;
		},
	);
});

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { ALL_FORMATS, BlobSource, BufferTarget, EncodedPacket, EncodedPacketSink, EncodedVideoPacketSource, Input, Output, WebMOutputFormat } from 'mediabunny';
import type { ProductVideoExportStrategy, ProductVideoExportStrategyEncodeRequest } from '../src/common/editor/controller/export/product-video-export-strategy.ts';
import { createVideoClip, createVideoSource, createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import type { VideoKeyframeOfflineVideoExportRequest } from '../src/common/editor/ui/video-keyframe-offline-video-export.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperProjectRuntimeSelection } from '../src/soundscaper/editor-project-runtime-selection.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperVideoExportStrategy } from '../src/soundscaper/video-export-strategy.ts';
import { COPY, createAudioEditorController, createMemoryEngine } from './helpers/audio-editor-controller-harness.js';
import { createMemoryFfmpeg } from './helpers/audio-editor-controller-fixtures.js';
import { installWebCodecsSupport } from './helpers/webcodecs-test-environment.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;
const RATE = { num: 4, den: 1 };
const FRAMES = 128;
type ControllerOptions = NonNullable<Parameters<typeof createAudioEditorController>[1]>;

void test('controller video export reuses its sealed plan while refusing unowned or invalid plans', async context => {
	context.after(installWebCodecsSupport());
	const media = await repeatedWebm();
	const source = createVideoSource({ id: 'camera-original', sampleFrameCount: FRAMES * SAMPLE_RATE / RATE.num,
		sourceFrameCount: FRAMES, frameRate: RATE, width: 1280, height: 720, mimeType: 'video/webm', videoCodec: 'vp9',
		contentSha256: digestBytes(media.bytes), timingDecision: { mode: 'conform-cfr-at-ingest', rate: RATE } });
	const sequence = { id: 'programme', rate: RATE, trackIds: ['picture-track'] };
	const clips = createFixtureArray(FRAMES, (index) => createVideoClip({
		id: `picture-${String(index)}`, sourceId: source.id, sequenceId: sequence.id, sequenceStartFrame: index,
		sequenceFrameCount: 1, sourceInFrame: index, sourceFrameCount: 1,
	}, { source, sequence, projectSampleRate: SAMPLE_RATE }));
	const project = createSoundscaperProject({ id: 'sealed-picture-delivery', sampleRate: SAMPLE_RATE,
		sources: [source], clips, tracks: [createVideoTrack({ id: 'picture-track', clipIds: clips.map(({ id }) => id) })],
		primarySequenceId: sequence.id, sequences: [sequence] });
	const sender = createSoundscaperEphemeralProjectStore();
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { try { await store.close(); } finally { await sender.close(); } });
	await sender.writeMediaAsset(source.storageKey, new Blob([media.bytes], { type: 'video/webm' }));
	const archive = createSoundscaperScapeNativeRuntime();
	const saved = await archive.exportScapeProject(project, sender);
	assert.ok(saved.blob);
	const runtime = createSoundscaperProjectRuntimeSelection();
	let encoderCalls = 0;
	const strategy = createSoundscaperVideoExportStrategy(runtime, {
		async encodeOffline(request: VideoKeyframeOfflineVideoExportRequest) {
			encoderCalls++;
			assert.equal(request.startFrame, 0);
			assert.equal(request.endFrame, source.sampleFrameCount);
			assert.deepEqual(request.sources.map(({ sourceId }) => sourceId), [source.id]);
			const bytes = new Uint8Array(await request.sources[0]!.blob.arrayBuffer());
			assert.deepEqual(bytes, media.bytes);
			return { bytes, byteLength: bytes.byteLength, format: 'webm', extension: '.webm', mimeType: 'video/webm',
				videoEncoder: 'webcodecs', frameCount: FRAMES, rgbaChunkCount: 0, outputChunkCount: 1 };
		},
		async encodeOfflineToSink() { assert.fail('This controller uses buffered delivery.'); },
	});
	const witnessed: { request?: ProductVideoExportStrategyEncodeRequest; ids?: readonly unknown[] } = {};
	const product: ProductVideoExportStrategy = {
		...strategy,
		createPlan(request) {
			const plan = strategy.createPlan(request);
			assert.ok(plan && 'activeClipIds' in plan && Array.isArray(plan.activeClipIds));
			assert.deepEqual(plan.activeClipIds, clips.map(({ id }) => id));
			assert.ok(Object.isFrozen(plan.activeClipIds));
			witnessed.ids = plan.activeClipIds;
			return plan;
		},
		async encode(request) { witnessed.request = request; return await strategy.encode(request); },
	};
	const controller = createAudioEditorController(null, { headless: true, productId: 'soundscaper', locale: 'en', copy: COPY,
		store, projectRuntime: runtime, sessionController: runtime.createSessionController(), scapeProjectRuntime: archive,
		engine: createMemoryEngine() as unknown as ControllerOptions['engine'],
		ffmpeg: createMemoryFfmpeg() as unknown as ControllerOptions['ffmpeg'], productVideoExportStrategy: product });
	context.after(async () => { await controller.dispose(); });
	await controller.ready;
	await controller.actions.project.openScapeFile(new File([saved.blob], 'Programme.sscape'), () => 'copy');
	assert.equal(controller.getSnapshot().readOnly, false);
	const descriptor = Object.getOwnPropertyDescriptor;
	let repeatedClipChecks = 0;
	const observed = context.mock.method(Object, 'getOwnPropertyDescriptor', (target: object, key: PropertyKey) => {
		if (target === witnessed.ids && key !== 'length' && new Error().stack?.includes('at ownedPlan')) repeatedClipChecks++;
		return descriptor(target, key);
	});
	let outcome: unknown;
	try { outcome = await controller.actions.video.export({ format: 'video-webm', includeAudio: false }); }
	finally { observed.mock.restore(); }
	assert.ok(outcome && typeof outcome === 'object' && 'url' in outcome && typeof outcome.url === 'string', controller.getSnapshot().status.message);
	const response = await fetch(outcome.url);
	assert.equal(response.ok, true);
	const delivered = new Uint8Array(await response.arrayBuffer());
	assert.deepEqual(delivered, media.bytes);
	const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(new Blob([delivered], { type: 'video/webm' })) });
	try {
		const picture = await input.getPrimaryVideoTrack();
		assert.ok(picture);
		let index = 0;
		for await (const packet of new EncodedPacketSink(picture).packets()) {
			assert.deepEqual(packet.data, media.samplePackets[index % media.samplePackets.length]?.data);
			assert.equal(packet.timestamp, index / RATE.num);
			index++;
		}
		assert.equal(index, FRAMES);
	} finally { input.dispose(); }
	const request = witnessed.request;
	assert.ok(request);
	await assert.rejects(strategy.encode({ ...request, plan: { ...request.plan } }), /not owned/u);
	await assert.rejects(strategy.encode({ ...request, plan: { ...request.plan, outputFrameCount: 0 } }), /outputFrameCount/u);
	await assert.rejects(strategy.encode({ ...request, canonicalProject: { ...request.canonicalProject } }), /not owned/u);
	assert.equal(encoderCalls, 1);
	context.diagnostic(`${String(repeatedClipChecks)} repeated clip plan field reads at encoder admission`);
	assert.equal(repeatedClipChecks, 0);
});

async function repeatedWebm() {
	const bytes = Uint8Array.from(await readFile(new URL('./browser/fixtures/corridorkey/cfr-colors.webm', import.meta.url)));
	const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(new Blob([bytes], { type: 'video/webm' })) });
	try {
		const track = await input.getPrimaryVideoTrack();
		assert.ok(track);
		const decoderConfig = await track.getDecoderConfig();
		assert.ok(decoderConfig);
		const samplePackets: EncodedPacket[] = [];
		for await (const packet of new EncodedPacketSink(track).packets()) samplePackets.push(packet);
		assert.equal(samplePackets.length, 4);
		const target = new BufferTarget();
		const output = new Output({ target, format: new WebMOutputFormat() });
		const picture = new EncodedVideoPacketSource('vp9');
		output.addVideoTrack(picture, { frameRate: RATE.num });
		await output.start();
		for (let index = 0; index < FRAMES; index++) {
			const packet = samplePackets[index % samplePackets.length]!;
			await picture.add(new EncodedPacket(packet.data, packet.type, index / RATE.num, 1 / RATE.num, index),
				index === 0 ? { decoderConfig } : undefined);
		}
		picture.close();
		await output.finalize();
		assert.ok(target.buffer);
		return { bytes: new Uint8Array(target.buffer), samplePackets };
	} finally { input.dispose(); }
}

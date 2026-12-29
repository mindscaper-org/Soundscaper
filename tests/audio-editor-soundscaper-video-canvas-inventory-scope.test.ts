/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { ALL_FORMATS, BlobSource, EncodedPacketSink, Input } from 'mediabunny';
import type { ProductVideoExportStrategy } from '../src/common/editor/controller/export/product-video-export-strategy.ts';
import {
	createAudioClip, createAudioSource, createAudioTrack, createVideoClip, createVideoSource, createVideoTrack,
} from '../src/common/editor/project-media-factory.ts';
import type { VideoKeyframeOfflineVideoExportRequest } from '../src/common/editor/ui/video-keyframe-offline-video-export.ts';
import { assertVideoKeyframeExportPlanV7 } from '../src/common/editor/video-keyframe-export-plan-v7.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperProjectRuntimeSelection } from '../src/soundscaper/editor-project-runtime-selection.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { createSoundscaperVideoKeyframeExportPlan } from '../src/soundscaper/video-export-plan.ts';
import { createSoundscaperVideoExportStrategy } from '../src/soundscaper/video-export-strategy.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { COPY, createAudioEditorController, createMemoryEngine } from './helpers/audio-editor-controller-harness.js';
import { createMemoryFfmpeg } from './helpers/audio-editor-controller-fixtures.js';
import { installWebCodecsSupport } from './helpers/webcodecs-test-environment.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;
const RATE = { num: 4, den: 1 };
const EXPORT_RANGE = { startFrame: SAMPLE_RATE, endFrame: 2 * SAMPLE_RATE };
type ControllerOptions = NonNullable<Parameters<typeof createAudioEditorController>[1]>;

void test('a range after picture retains the canvas geometry and needs no picture inputs', () => {
	const sequence = { id: 'programme', rate: RATE, trackIds: ['picture-track', 'guide-track'] };
	const source = createVideoSource({
		id: 'camera', sampleFrameCount: SAMPLE_RATE, sourceFrameCount: 4, frameRate: RATE, width: 640, height: 360,
		mimeType: 'video/webm', videoCodec: 'vp9', contentSha256: 'a'.repeat(64),
		timingDecision: { mode: 'conform-cfr-at-ingest', rate: RATE },
	});
	const picture = createVideoClip({
		id: 'picture', sourceId: source.id, sequenceId: sequence.id, sequenceStartFrame: 0,
		sequenceFrameCount: 4, sourceInFrame: 0, sourceFrameCount: 4,
	}, { source, sequence, projectSampleRate: SAMPLE_RATE });
	const guide = createAudioSource({ id: 'guide', sampleRate: SAMPLE_RATE, channelCount: 1, frameCount: 2 * SAMPLE_RATE });
	const audio = createAudioClip({ id: 'audio', sourceId: guide.id, durationFrames: guide.frameCount });
	const project = createSoundscaperProject({
		id: 'picture-gap', sampleRate: SAMPLE_RATE, sources: [source, guide], clips: [picture, audio],
		tracks: [createVideoTrack({ id: 'picture-track', clipIds: [picture.id] }),
			createAudioTrack({ id: 'guide-track', clipIds: [audio.id] })],
		primarySequenceId: sequence.id, sequences: [sequence],
	});
	const plan = createSoundscaperVideoKeyframeExportPlan(createSoundscaperProjectRuntimeSelection(), project, {
		format: 'webm', range: EXPORT_RANGE, includeAudio: true, canvas: { backgroundColor: '#336699' },
	});
	assertVideoKeyframeExportPlanV7(plan);
	assert.deepEqual(plan.activeClipIds, []);
	assert.deepEqual(plan.activeSourceIds, []);
	assert.deepEqual(plan.inputs.map(({ kind }) => kind), ['staged-audio-mix']);
	assert.deepEqual(plan.range, { ...EXPORT_RANGE, durationFrames: SAMPLE_RATE });
	assert.equal(plan.outputFrameCount, 4);
	assert.deepEqual(plan.canvas, {
		width: 640, height: 360, frameRate: RATE, fit: 'contain', pixelFormat: 'yuv420p',
		backgroundColor: '#336699', referenceClipId: null, referenceSourceId: null,
	});
});

for (const multiplePictures of [false, true]) void test(`keyed selection export scopes its canvas to ${multiplePictures ? 'multiple pictures' : 'one picture'}`, async context => {
	context.after(installWebCodecsSupport());
	const original = Uint8Array.from(await readFile(new URL('./browser/fixtures/corridorkey/cfr-colors.webm', import.meta.url)));
	const pictureBodies = ['active-camera', 'earlier-camera', 'hidden-camera', ...(multiplePictures ? ['overlay-camera'] : [])].map(id => createVideoSource({
		id, sampleFrameCount: SAMPLE_RATE, sourceFrameCount: 4, frameRate: RATE, width: 1280, height: 720,
		mimeType: 'video/webm', videoCodec: 'vp9', contentSha256: digestBytes(original),
		timingDecision: { mode: 'conform-cfr-at-ingest', rate: RATE },
	}));
	const [camera, earlierCamera, hiddenCamera] = pictureBodies;
	assert.ok(camera && earlierCamera && hiddenCamera);
	const sequence = { id: 'programme', rate: RATE,
		trackIds: ['picture-track', ...(multiplePictures ? ['overlay-track'] : []), 'hidden-track', 'guide-track'] };
	const pictureClip = (id: string, source: typeof camera, sequenceStartFrame: number) => createVideoClip({
		id, sourceId: source.id, sequenceId: sequence.id, sequenceStartFrame, sequenceFrameCount: 4, sourceInFrame: 0,
		sourceFrameCount: 4,
	}, { source, sequence, projectSampleRate: SAMPLE_RATE });
	const picture = pictureClip('active-picture', camera, 4);
	const earlier = pictureClip('earlier-picture', earlierCamera, 0);
	const hidden = pictureClip('hidden-picture', hiddenCamera, 4);
	// An equal start on another track retains track priority, even with a lexically earlier clip ID.
	const overlayCamera = pictureBodies[3];
	const overlay = overlayCamera ? pictureClip('a-overlay-picture', overlayCamera, 4) : null;
	const activeClipIds = overlay ? [picture.id, overlay.id] : [picture.id];
	const activeSourceIds = overlayCamera ? [camera.id, overlayCamera.id] : [camera.id];
	const guides = createFixtureArray(32, (index) => {
		const source = createAudioSource({ id: `guide-source-${String(index)}`, sampleRate: SAMPLE_RATE, channelCount: 1, frameCount: 32 });
		const clip = createAudioClip({ id: `guide-clip-${String(index)}`, sourceId: source.id, durationFrames: 32,
			timelineStartFrame: SAMPLE_RATE + 32 * index });
		return { source, clip };
	});
	const project = createSoundscaperProject({
		id: 'selection-canvas-custody', sampleRate: SAMPLE_RATE,
		sources: [...pictureBodies, ...guides.map(({ source }) => source)],
		clips: [earlier, picture, ...(overlay ? [overlay] : []), hidden, ...guides.map(({ clip }) => clip)],
		tracks: [createVideoTrack({ id: 'picture-track', clipIds: [earlier.id, picture.id] }),
			...(overlay ? [createVideoTrack({ id: 'overlay-track', clipIds: [overlay.id] })] : []),
			createVideoTrack({ id: 'hidden-track', hidden: true, clipIds: [hidden.id] }),
			createAudioTrack({ id: 'guide-track', clipIds: guides.map(({ clip }) => clip.id) })],
		primarySequenceId: sequence.id, sequences: [sequence],
	});
	const sender = createSoundscaperEphemeralProjectStore();
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { try { await store.close(); } finally { await sender.close(); } });
	for (const source of pictureBodies) await sender.writeMediaAsset(source.storageKey, new Blob([original], { type: 'video/webm' }));
	const pcm = createFixtureSamples(32, (frame) => frame === 5 ? -0 : (frame % 9 - 4) / 16);
	for (const { source } of guides) {
		const writer = await sender.beginSourceWrite(source.storageKey, source);
		await writer.write([pcm]); await writer.commit();
	}
	const archive = createSoundscaperScapeNativeRuntime();
	const saved = await archive.exportScapeProject(project, sender);
	assert.ok(saved.blob);
	const runtime = createSoundscaperProjectRuntimeSelection();
	const strategy = createSoundscaperVideoExportStrategy(runtime, {
		async encodeOffline(request: VideoKeyframeOfflineVideoExportRequest) {
			assert.deepEqual([request.startFrame, request.endFrame], [EXPORT_RANGE.startFrame, EXPORT_RANGE.endFrame]);
			assert.deepEqual(request.sources.map(({ sourceId }) => sourceId), activeSourceIds);
			const [primary, ...additional] = request.sources;
			assert.ok(primary);
			const bytes = new Uint8Array(await primary.blob.arrayBuffer());
			assert.deepEqual(bytes, original);
			for (const source of additional) assert.deepEqual(new Uint8Array(await source.blob.arrayBuffer()), original);
			return { bytes, byteLength: bytes.byteLength, format: 'webm', extension: '.webm', mimeType: 'video/webm',
				videoEncoder: 'webcodecs', frameCount: 4, rgbaChunkCount: 0, outputChunkCount: 1 };
		},
		async encodeOfflineToSink() { assert.fail('This controller uses buffered delivery.'); },
	});
	const product: ProductVideoExportStrategy = {
		...strategy,
		createPlan(request) {
			const plan = strategy.createPlan(request);
			assertVideoKeyframeExportPlanV7(plan);
			assert.deepEqual(plan.activeClipIds, activeClipIds);
			assert.deepEqual(plan.activeSourceIds, activeSourceIds);
			assert.deepEqual([plan.canvas.width, plan.canvas.height, plan.canvas.frameRate], [1280, 720, RATE]);
			assert.deepEqual([plan.canvas.referenceClipId, plan.canvas.referenceSourceId], [picture.id, camera.id]);
			return plan;
		},
	};
	const controller = createAudioEditorController(null, { headless: true, productId: 'soundscaper', locale: 'en', copy: COPY,
		store, projectRuntime: runtime, sessionController: runtime.createSessionController(), scapeProjectRuntime: archive,
		engine: createMemoryEngine() as unknown as ControllerOptions['engine'],
		ffmpeg: createMemoryFfmpeg() as unknown as ControllerOptions['ffmpeg'], productVideoExportStrategy: product });
	context.after(async () => { await controller.dispose(); });
	await controller.ready;
	await controller.actions.project.openScapeFile(new File([saved.blob], 'Camera.sscape'), () => 'copy');

	const set = Map.prototype.set;
	let unrelated = 0;
	const probe = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
		if (typeof key === 'string' && (key.startsWith('guide-') || key.startsWith('earlier-') || key.startsWith('hidden-'))) {
			const stack = new Error().stack ?? '';
			if (stack.includes('at firstVisibleTimelineVideo') && stack.includes('at buildSoundscaperVideoKeyframeExportPlan')) unrelated++;
		}
		return set.call(this, key, value);
	});
	let result: unknown;
	try { result = await controller.actions.video.export({ format: 'video-webm', range: EXPORT_RANGE, includeAudio: false }); }
	finally { probe.mock.restore(); }
	assert.ok(result && typeof result === 'object' && 'url' in result && typeof result.url === 'string', controller.getSnapshot().status.message);
	const response = await fetch(result.url);
	assert.equal(response.ok, true);
	const delivered = new Uint8Array(await response.arrayBuffer());
	assert.deepEqual(delivered, original);
	const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(new Blob([delivered], { type: 'video/webm' })) });
	try {
		const track = await input.getPrimaryVideoTrack();
		assert.ok(track);
		const timestamps: number[] = [];
		for await (const packet of new EncodedPacketSink(track).packets()) timestamps.push(packet.timestamp);
		assert.deepEqual(timestamps, [0, 0.25, 0.5, 0.75]);
	} finally { input.dispose(); }
	assertPcmChannelsEqual(await readCustodyPcm(store, guides[0]!.source), [pcm], 'untouched guide PCM with signed zero');
	const request = { format: 'webm', range: EXPORT_RANGE, includeAudio: false } as const;
	const explicitSize = createSoundscaperVideoKeyframeExportPlan(runtime, project, {
		...request, canvas: { size: { width: 640, height: 360 }, fit: 'cover' },
	});
	assert.deepEqual([explicitSize.canvas.width, explicitSize.canvas.height, explicitSize.canvas.fit,
		explicitSize.canvas.referenceClipId], [640, 360, 'cover', picture.id]);
	const visible = createSoundscaperVideoKeyframeExportPlan(runtime, project, {
		...request, canvas: { isTrackVisible(track: unknown) {
			if (!track || typeof track !== 'object' || !('id' in track) || track.id !== 'picture-track') return false;
			assert.ok('clipIds' in track);
			assert.deepEqual(track.clipIds, [earlier.id, picture.id]);
			return true;
		} },
	});
	assert.equal(visible.canvas.referenceClipId, picture.id);
	assert.throws(() => createSoundscaperVideoKeyframeExportPlan(runtime, project, {
		...request, canvas: { isTrackVisible: () => false },
	}), /active canvas reference/u);
	if (overlay && overlayCamera) {
		const requested = createSoundscaperVideoKeyframeExportPlan(runtime, project, {
			...request, canvas: { isTrackVisible: (track: unknown) => Boolean(track && typeof track === 'object' && 'id' in track && track.id === 'overlay-track') },
		});
		assert.deepEqual([requested.canvas.referenceClipId, requested.canvas.referenceSourceId], [overlay.id, overlayCamera.id]);
		const solo = createSoundscaperVideoKeyframeExportPlan(runtime, { ...project,
			tracks: project.tracks.map(track => track.id === 'overlay-track' ? { ...track, solo: true, hidden: true } : track),
		}, request);
		assert.deepEqual(solo.activeClipIds, [overlay.id]);
		assert.deepEqual([solo.canvas.referenceClipId, solo.canvas.referenceSourceId], [overlay.id, overlayCamera.id]);
	}
	context.diagnostic(`Unrelated records indexed for the canvas: ${String(unrelated)}`);
	assert.equal(unrelated, 0);
});

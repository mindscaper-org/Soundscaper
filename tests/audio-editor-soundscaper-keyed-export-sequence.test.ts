/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { ALL_FORMATS, BlobSource, EncodedPacketSink, Input } from 'mediabunny';
import { acquireVideoExportTimingIndexes } from '../src/common/editor/controller/export/video-export-timing.ts';
import { createAudioClip, createAudioSource, createAudioTrack, createVideoClip, createVideoSource, createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import { assertVideoKeyframeExportPlanV7 } from '../src/common/editor/video-keyframe-export-plan-v7.ts';
import { createVideoTimingAssetPublication } from '../src/common/editor/video-timing-asset.ts';
import { createContainerVideoTimingProbe } from '../src/common/editor/video-timing-demux.ts';
import { probeVideoTiming } from '../src/common/editor/video-timing-probe.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { canonicalMediaContentBlob } from '../src/common/media/content-digest.ts';
import { createSoundscaperPlaybackProjectService } from '../src/soundscaper/editor-project-playback.ts';
import { createSoundscaperProjectRuntimeSelection } from '../src/soundscaper/editor-project-runtime-selection.ts';
import { createSoundscaperProject, validateSoundscaperProject, type SoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { createSoundscaperVideoExportStrategy, type SoundscaperVideoExportStrategyDependencies } from '../src/soundscaper/video-export-strategy.ts';
import { videoTimingProbeMedia } from './browser/fixtures/video-timing-probe-media.js';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';
import { isObjectValue } from '../src/common/foundation/object-value.ts';

const SAMPLE_RATE = 48_000;
const RATE = { num: 4, den: 1 };

for (const variant of ['single-sequence', 'overlapping-secondary', 'soloed-secondary'] as const) {
	void test(`keyed export delivers only the primary sequence after reopening ${variant}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const receiver = createSoundscaperEphemeralProjectStore();
		context.after(async () => { try { await sender.close(); } finally { await receiver.close(); } });
		const selectedBytes = Uint8Array.from(await readFile(new URL('./browser/fixtures/corridorkey/cfr-colors.webm', import.meta.url)));
		const selected = createVideoSource({ id: 'selected-original', name: 'Selected original', mimeType: 'video/webm', width: 1280, height: 720,
			contentSha256: digestBytes(selectedBytes), sampleFrameCount: SAMPLE_RATE, sourceFrameCount: 4, frameRate: RATE, videoCodec: 'vp9',
			timingDecision: { mode: 'conform-cfr-at-ingest', rate: RATE },
		});
		await sender.writeMediaAsset(selected.storageKey, new Blob([selectedBytes], { type: selected.mimeType }));
		const sources: SoundscaperProject['sources'][number][] = [selected];
		const main = { id: 'programme', rate: RATE, trackIds: ['programme-track'] };
		const sequences = [main];
		const picture = createVideoClip({ id: 'programme-picture', sourceId: selected.id, sequenceId: main.id,
			sequenceStartFrame: 0, sequenceFrameCount: 4, sourceInFrame: 0, sourceFrameCount: 4,
		}, { source: selected, sequence: main, projectSampleRate: SAMPLE_RATE });
		const clips: SoundscaperProject['clips'][number][] = [picture];
		const tracks: SoundscaperProject['tracks'][number][] = [createVideoTrack({ id: 'programme-track', clipIds: [picture.id] })];
		const guidePcm = createFixtureSamples(64, (frame) => frame === 0 ? -0 : (frame % 11 - 5) / 32);
		const guide = variant === 'single-sequence'
			? createAudioSource({ id: 'guide-recording', frameCount: guidePcm.length, sampleRate: SAMPLE_RATE, channelCount: 1 }) : null;
		if (guide) {
			const guides = createFixtureArray(128, (index) => createAudioClip({
				id: `guide-${index}`, sourceId: guide.id, anchor: 'musical',
				musicalStartBeat: { num: index, den: 128 }, durationFrames: guidePcm.length,
			}));
			const writer = await sender.beginSourceWrite(guide.storageKey, guide);
			await writer.write([guidePcm]);
			await writer.commit();
			sources.push(guide);
			clips.push(...guides);
			tracks.push(createAudioTrack({ id: 'guides', clipIds: guides.map(({ id }) => id) }));
			main.trackIds.push('guides');
		}
		if (variant !== 'single-sequence') {
			const media = videoTimingProbeMedia[0];
			assert.ok(media);
			const alternate = new Blob([Uint8Array.from(media.file.buffer)], { type: media.file.mimeType });
			const probe = await probeVideoTiming(alternate, { probes: [createContainerVideoTimingProbe()] });
			assert.ok(probe.decision === 'timing-asset');
			const timing = createVideoTimingAssetPublication(media.sourceSha256, probe.timing);
			const source = createVideoSource({ id: 'other-original', name: 'Unselected original', mimeType: media.file.mimeType,
				width: media.coded.width, height: media.coded.height, sampleFrameCount: Number(probe.timing.endTicks) * SAMPLE_RATE / probe.timing.timescale,
				sourceFrameCount: probe.timing.frameCount, frameRate: probe.nominalRate, contentSha256: media.sourceSha256,
				timingAsset: timing.reference, timingDecision: { mode: 'exact', rate: probe.nominalRate },
				characteristics: probe.characteristics, videoCodec: probe.characteristics.videoCodec,
			});
			const sequence = { id: 'alternate', rate: RATE, trackIds: ['alternate-track'] };
			const clip = createVideoClip({ id: 'other-picture', sourceId: source.id, sequenceId: sequence.id,
				sequenceStartFrame: 0, sequenceFrameCount: 8, sourceInFrame: 0, sourceFrameCount: source.sourceFrameCount,
			}, { source, sequence, projectSampleRate: SAMPLE_RATE });
			const alternateClips = [clip];
			if (variant === 'overlapping-secondary') for (let index = 1; index <= 128; index += 1) {
				alternateClips.push(createVideoClip({ id: `other-picture-${index}`, sourceId: source.id, sequenceId: sequence.id,
					sequenceStartFrame: index * 8, sequenceFrameCount: 8, sourceInFrame: 0, sourceFrameCount: source.sourceFrameCount,
				}, { source, sequence, projectSampleRate: SAMPLE_RATE }));
			}
			await sender.writeMediaAsset(source.storageKey, alternate);
			await sender.writeMediaAsset(timing.reference.storageKey, new Blob([Uint8Array.from(timing.bytes)]));
			sources.push(source);
			sequences.push(sequence);
			clips.push(...alternateClips);
			tracks.push(createVideoTrack({ id: 'alternate-track', clipIds: alternateClips.map(({ id }) => id), solo: variant === 'soloed-secondary' }));
		}
		const folders = [
			{ id: 'programme-folder', name: 'Selected picture' },
			...createFixtureArray(31, (index) => ({ id: `review-folder-${index}`, name: `Review ${index + 1}` })),
		];
		const hierarchy = sequences.map(sequence => sequence.id === main.id ? { ...sequence, trackNodes: [
			{ kind: 'folder' as const, id: 'programme-folder', parentFolderId: null },
			{ kind: 'track' as const, id: 'programme-track', parentFolderId: 'programme-folder' },
			...folders.slice(1).map(({ id }) => ({ kind: 'folder' as const, id, parentFolderId: null })),
			...(guide ? [{ kind: 'track' as const, id: 'guides', parentFolderId: null }] : []),
		] } : sequence);
		if (variant === 'soloed-secondary') {
			hierarchy.reverse();
			tracks.reverse();
		}
		const project = createSoundscaperProject({ id: 'export-selected-sequence', sampleRate: SAMPLE_RATE,
			primarySequenceId: main.id, sources, clips, tracks, trackFolders: folders,
			sequences: hierarchy,
		});
		const archive = createSoundscaperScapeNativeRuntime();
		const saved = await archive.exportScapeProject(project, sender);
		assert.ok(saved.blob);
		await archive.importScapeProject(saved.blob, receiver);
		const reopened: unknown = await receiver.loadProject(project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.deepEqual(reopened.clips, project.clips);
		if (guide) assertPcmChannelsEqual(await readCustodyPcm(receiver, guide), [guidePcm], 'independent guide PCM');
		const runtime = createSoundscaperProjectRuntimeSelection();
		const dependencies = {
			async encodeOffline(request) {
				assert.equal(request.startFrame, 0);
				assert.equal(request.endFrame, SAMPLE_RATE);
				assert.deepEqual(request.sources.map(({ sourceId }) => sourceId), [selected.id]);
				const bytes = new Uint8Array(await request.sources[0]!.blob.arrayBuffer());
				assert.deepEqual(bytes, selectedBytes);
				return { bytes, byteLength: bytes.byteLength, format: 'webm', extension: '.webm', mimeType: 'video/webm',
					videoEncoder: 'webcodecs', frameCount: 4, rgbaChunkCount: 0, outputChunkCount: 1 };
			},
			async encodeOfflineToSink() { assert.fail('This project uses buffered delivery.'); },
		} satisfies SoundscaperVideoExportStrategyDependencies;
		const strategy = createSoundscaperVideoExportStrategy(runtime, dependencies);
		const delivery = createSoundscaperPlaybackProjectService().projectForVideoRenderedFallbackDelivery(reopened);
		const exportProject = strategy.createExportProject({ canonicalProject: reopened, delivery });
		assert.deepEqual((exportProject.clips as SoundscaperProject['clips']).filter(clip => clip.kind === 'video').map(({ id }) => id), [picture.id]);
		assert.ok(Object.isFrozen(exportProject));
		assert.ok(Object.isFrozen((exportProject.clips as readonly unknown[])[0]));
		const planRequest = { canonicalProject: reopened, exportProject, format: 'webm', range: 'project', includeAudio: false, canvas: undefined } as const;
		let planClipFreezes = 0;
		let coordinateReprojections = 0;
		let folderProjectionReads = 0;
		const folderIds = new Set(folders.map(({ id }) => id));
		const descriptor = Object.getOwnPropertyDescriptor;
		const observedFolders = context.mock.method(Object, 'getOwnPropertyDescriptor', (target: object, key: PropertyKey) => {
			if (key === 'name' && folderIds.has((target as { id?: string }).id ?? '')) {
				const stack = new Error().stack ?? '';
				if (stack.includes('at mediaProjectionLineage') && stack.includes('at projectTrackFolderMediaStateV12')) {
					folderProjectionReads += 1;
				}
			}
			return descriptor(target, key);
		});
		const clipIds = new Set(clips.map(({ id }) => id));
		const observedClips = new WeakSet<object>();
		const freeze = Object.freeze;
		const observedFreeze = context.mock.method(Object, 'freeze', function observePlanClipFreeze<T>(value: T) {
			if (isObjectValue(value) && 'coordinateDomain' in value && value.coordinateDomain === 'resolved-samples'
				&& 'id' in value && typeof value.id === 'string' && clipIds.has(value.id)) {
				const stack = new Error().stack ?? '';
				if (stack.includes('at resolveRuntimeClipProjection') && stack.includes('at buildSoundscaperVideoKeyframeExportPlan')) {
					coordinateReprojections += 1;
				}
				if (observedClips.has(value)) planClipFreezes += 1;
				observedClips.add(value);
			}
			return freeze(value);
		});
		let plan: ReturnType<typeof strategy.createPlan>;
		try { plan = strategy.createPlan(planRequest); }
		finally { observedFreeze.mock.restore(); observedFolders.mock.restore(); }
		assert.ok(plan);
		assertVideoKeyframeExportPlanV7(plan);
		const reads: string[] = [];
		const load = async (storageKey: string): Promise<Blob | null> => {
			reads.push(storageKey);
			const body = await receiver.loadMediaAsset(storageKey);
			return body == null ? null : canonicalMediaContentBlob(body);
		};
		const timing = await acquireVideoExportTimingIndexes(exportProject, { loadMediaAsset: load }, {
			findClip: (_project, id) => (exportProject.clips as SoundscaperProject['clips']).find(clip => clip.id === id),
			findSource: (_project, id) => (exportProject.sources as SoundscaperProject['sources']).find(source => source.id === id),
		}, { requiredSourceIds: plan.activeSourceIds, assertCurrent() {} });
		try {
			const body = await load(selected.storageKey);
			assert.ok(body);
			const output = await strategy.encode({ canonicalProject: reopened, exportProject, plan,
				timingBySourceId: timing.timingBySourceId, videoBlobs: new Map([[selected.id, body]]), audioMix: null,
				maximumOutputBytes: 1024 * 1024, webCodecs: null, editorFfmpeg: null, signal: new AbortController().signal, assertCurrent() {},
			});
			assert.deepEqual(output.bytes, selectedBytes);
			const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(new Blob([Uint8Array.from(output.bytes)])) });
			try {
				const video = await input.getPrimaryVideoTrack();
				assert.ok(video);
				let frames = 0;
				for await (const _packet of new EncodedPacketSink(video).packets()) frames += 1;
				assert.equal(frames, 4);
			} finally { input.dispose(); }
		} finally { timing.release(); }
		assert.deepEqual(reads, [selected.storageKey]);
		assert.deepEqual(plan.activeSourceIds, [selected.id]);
		assert.equal(plan.range.endFrame, SAMPLE_RATE);
		assert.equal(plan.outputFrameCount, 4);
		assert.deepEqual([plan.canvas.width, plan.canvas.height, plan.canvas.frameRate], [1280, 720, RATE]);
		const backgroundPlan = strategy.createPlan({ ...planRequest, range: { startFrame: SAMPLE_RATE, endFrame: 2 * SAMPLE_RATE } });
		assertVideoKeyframeExportPlanV7(backgroundPlan);
		assert.deepEqual(backgroundPlan.activeClipIds, []);
		assert.deepEqual(backgroundPlan.activeSourceIds, []);
		assert.deepEqual(backgroundPlan.inputs, []);
		assert.equal(backgroundPlan.outputFrameCount, 4);
		assert.deepEqual(backgroundPlan.canvas, { ...plan.canvas, referenceClipId: null, referenceSourceId: null });
		if (variant === 'single-sequence') {
			let projectedSource: object | undefined;
			const adapter = createSoundscaperVideoExportStrategy({ ...runtime, projectForRuntimeConsumers(value) {
				const projected = runtime.projectForRuntimeConsumers(value);
				assert.ok(Array.isArray(projected.sources));
				const source: unknown = projected.sources[0];
				assert.ok(source && typeof source === 'object');
				projectedSource = source;
				return projected;
			} }, dependencies);
			const adapterExport = adapter.createExportProject({ canonicalProject: reopened, delivery });
			const adapterPlan = adapter.createPlan({ ...planRequest, exportProject: adapterExport, get canvas() {
				assert.ok(projectedSource);
				assert.equal(Reflect.set(projectedSource, 'width', 64), false, 'the adapted projection stays sealed during request inspection');
				return undefined;
			} });
			assert.deepEqual(adapterPlan, plan);
			const hidden = createSoundscaperProject({ ...reopened, trackFolders: reopened.trackFolders.map(folder => ({ ...folder, hidden: true })) });
			const hiddenDelivery = createSoundscaperPlaybackProjectService().projectForVideoRenderedFallbackDelivery(hidden);
			const hiddenExport = strategy.createExportProject({ canonicalProject: hidden, delivery: hiddenDelivery });
			assert.throws(() => strategy.createPlan({ ...planRequest, canonicalProject: hidden, exportProject: hiddenExport }), /no visible video clip/u);
		} else {
			const alternate = reopened.tracks.find(track => track.id === 'alternate-track');
			assert.ok(alternate);
			const replacementName = `Z${alternate.name.slice(1)}`;
			assert.notEqual(replacementName, alternate.name);
			Object.assign(alternate, { name: replacementName });
			assert.throws(() => strategy.createPlan(planRequest), /diverge|stale|snapshot/u);
		}
		assert.equal(planClipFreezes, 0, `${clips.length} fresh plan clips need no second freeze pass`);
		assert.equal(coordinateReprojections, 0, 'the freshly resolved coordinates should be reused through the plan');
		assert.equal(folderProjectionReads, folders.length, 'canonical proof and plan share one folder projection');
	});
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createAudioClip, createAudioSource, createVideoClip, createVideoSource, createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import { resolveRuntimeProjectProjection } from '../src/common/editor/runtime-clip-projection.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { canonicalMediaContentBlob } from '../src/common/media/content-digest.ts';
import { createSoundscaperProjectRuntimeSelection } from '../src/soundscaper/editor-project-runtime-selection.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { COPY, createAudioEditorController, createMemoryEngine, createProjectStore } from './helpers/audio-editor-controller-harness.js';
import { createMemoryFfmpeg } from './helpers/audio-editor-controller-fixtures.js';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { routeRippleProject } from './helpers/next-route-ripple-project.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';
import { isObjectValue } from '../src/common/foundation/object-value.ts';

type ControllerOptions = NonNullable<Parameters<typeof createAudioEditorController>[1]>;

for (const ripple of [false, true]) {
	void test(`clip deletion resolves only its removed automation geometry (ripple ${ripple})`, async context => {
		const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: context.name });
		const runtime = createSoundscaperProjectRuntimeSelection();
		const archiveRuntime = createSoundscaperScapeNativeRuntime();
		const { project: base, source: voice } = routeRippleProject();
		const guide = createAudioSource({ id: 'guide-pcm', sampleRate: 48_000, frameCount: 128, channelCount: 1 });
		const pcm = createFixtureSamples(guide.frameCount, (index) => index === 0 ? -0 : (index % 29 - 14) / 32);
		const voicePcm = new Float32Array(voice.frameCount).fill(0.25);
		for (const [source, samples] of [[guide, pcm], [voice, voicePcm]] as const) {
			const writer = await store.beginSourceWrite(source.storageKey, source);
			await writer.write([samples]);
			await writer.commit();
		}
		const guides = createFixtureArray(64, (index) => createAudioClip({
			id: `guide-${index}`, sourceId: guide.id, anchor: 'musical',
			musicalStartBeat: { num: index, den: 8 }, durationFrames: guide.frameCount,
		}));
		const cameraBytes = Uint8Array.from(await readFile(new URL('./browser/fixtures/corridorkey/cfr-colors.webm', import.meta.url)));
		const rate = { num: 4, den: 1 };
		const camera = createVideoSource({ id: 'camera', mimeType: 'video/webm', width: 1_280, height: 720,
			contentSha256: digestBytes(cameraBytes), sampleFrameCount: 48_000, sourceFrameCount: 4, frameRate: rate, videoCodec: 'vp9' });
		await store.writeMediaAsset(camera.storageKey, new Blob([cameraBytes], { type: camera.mimeType }));
		const sequence = { id: base.primarySequenceId, rate };
		const pictures = [0, 16].map((sequenceStartFrame, index) => createVideoClip({
			id: `picture-${index}`, sourceId: camera.id, sequenceId: sequence.id, sequenceStartFrame,
			sequenceFrameCount: 4, sourceInFrame: 0, sourceFrameCount: 4, avLinkId: index === 0 ? 'sync-first' : 'sync-later',
		}, { source: camera, sequence, projectSampleRate: 48_000 }));
		const tracks = [createVideoTrack({ id: 'camera-track', clipIds: pictures.map(({ id }) => id), laneGroupId: 'synchronized' }),
			...base.tracks.map(track => track.id === 'voice'
				? { ...track, laneGroupId: 'synchronized' } : { ...track, clipIds: guides.map(({ id }) => id) })];
		const clips = [...base.clips.flatMap(clip => clip.id === 'first' ? [{ ...clip, avLinkId: 'sync-first' }]
			: clip.id === 'later' ? [{ ...clip, avLinkId: 'sync-later' }] : []), ...guides, ...pictures];
		const project = createSoundscaperProject({ ...base, sources: [...base.sources, guide, camera], clips, tracks,
			sequences: [{ ...sequence, trackIds: tracks.map(({ id }) => id) }],
		});
		const archive = await archiveRuntime.exportScapeProject(project, store);
		assert.ok(archive.blob instanceof Blob);
		const controller = createAudioEditorController(null, { headless: true, productId: 'soundscaper', locale: 'en', copy: COPY, store,
			projectRuntime: runtime, sessionController: runtime.createSessionController(), scapeProjectRuntime: archiveRuntime,
			engine: createMemoryEngine() as unknown as ControllerOptions['engine'],
			ffmpeg: createMemoryFfmpeg() as unknown as ControllerOptions['ffmpeg'],
		});
		context.after(async () => { await controller.dispose(); });
		await controller.ready;
		await controller.actions.project.openScapeFile(new File([archive.blob], 'Camera scene.sscape'), () => 'copy');
		assert.equal(controller.getSnapshot().readOnly, false);
		controller.actions.timeline.selectClip('first');
		const opened: unknown = controller.project;
		assert.ok(validateSoundscaperProject(opened));

		const freeze = Object.freeze;
		const projected = new Set<string>();
		const owners: string[] = [];
		const set = Map.prototype.set;
		const measuredOwners = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
			if (typeof key === 'string' && typeof value === 'string') {
				const stack = new Error().stack ?? '';
				if (stack.includes('at trackOwnership') && stack.includes('at removedClipPlan')) owners.push(key);
			}
			return set.call(this, key, value);
		});
		const measured = context.mock.method(Object, 'freeze', (value: unknown) => {
			if (isObjectValue(value) && 'coordinateDomain' in value && value.coordinateDomain === 'resolved-samples'
				&& 'id' in value && typeof value.id === 'string' && new Error().stack?.includes('at removedClipPlan')) projected.add(value.id);
			return freeze(value);
		});
		try {
			if (ripple) controller.actions.edit.deletePerTrackRipple();
			else controller.actions.edit.deleteLeaveGap();
		} finally { measured.mock.restore(); measuredOwners.mock.restore(); }

		const result: unknown = controller.project;
		assert.ok(validateSoundscaperProject(result));
		assert.ok(!result.clips.some(clip => clip.id === 'first' || clip.id === 'picture-0'));
		const expected = ripple ? 144_000 : 192_000;
		const placement = resolveRuntimeProjectProjection(result).clips.filter(clip => clip.avLinkId === 'sync-later');
		assert.deepEqual(placement.map(clip => [clip.id, clip.timelineStartFrame, clip.timelineEndFrame]),
			[['later', expected, expected + 48_000], ['picture-1', expected, expected + 48_000]]);
		assert.equal(result.automationLanes.find(lane => lane.id === 'voice-output')?.points.find(point => point.id === 'voice-later')?.position, expected);
		assert.deepEqual(result.automationLanes.filter(lane => lane.id !== 'voice-output'), opened.automationLanes.filter(lane => lane.id !== 'voice-output'));
		assert.deepEqual(result.clips.filter(clip => clip.sourceId === guide.id), opened.clips.filter(clip => clip.sourceId === guide.id));
		assertPcmChannelsEqual(await readCustodyPcm(store, guide), [pcm], 'unchanged musical guide PCM');
		assertPcmChannelsEqual(await readCustodyPcm(store, voice), [voicePcm], 'unchanged linked voice PCM');
		assert.deepEqual(new Uint8Array(await canonicalMediaContentBlob(await store.loadMediaAsset(camera.storageKey)).arrayBuffer()), cameraBytes);
		controller.actions.edit.undo();
		assert.deepEqual(controller.project?.clips, opened.clips);
		assert.deepEqual(controller.project?.automationLanes, opened.automationLanes);
		controller.actions.edit.redo();
		assert.deepEqual(controller.project?.clips, result.clips);
		assert.deepEqual(controller.project?.automationLanes, result.automationLanes);
		const removedIds = ripple ? ['first', 'picture-0'] : [];
		assert.deepEqual([...projected].sort(), removedIds);
		assert.equal(owners.length, removedIds.length, 'ripple automation indexes only owners of removed clips');
		assert.deepEqual(owners.sort(), removedIds);
	});
}

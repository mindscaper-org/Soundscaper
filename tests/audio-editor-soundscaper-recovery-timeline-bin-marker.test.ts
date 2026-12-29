/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createProjectVisualService } from '../src/common/editor/controller/document/project-visual-service.ts';
import { createAudioClip, createAudioSource, createAudioTrack, createVideoClip, createVideoSource, createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { resolveRuntimeClipProjection } from '../src/common/editor/runtime-clip-projection.ts';
import { createVideoExportPlan } from '../src/common/editor/video-export.js';
import { digestBytes } from '../src/common/media/bytes.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;
const ONE_PICTURE = 12_000;
const DIALOGUE = createFixtureSamples(ONE_PICTURE, (frame) => frame === 0 ? -0 : (frame % 23 - 11) / 32);
const AMBIENCE = createFixtureSamples(ONE_PICTURE, (frame) => (frame % 13 - 6) / 64);

for (const damage of ['unrelated-metadata', 'missing-picture-bin-marker', 'missing-audio-bin-marker', 'explicit-foreign-marker',
	'invalid-picture-placement', 'bad-picture-digest', 'competing-track-owner', 'competing-bin-owner', 'competing-clip-id'] as const) {
	void test(`A real Recover Copy preserves the original timeline A/V pair after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const recipient = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); await recipient.close(); });
		const videoBytes = Uint8Array.from(await readFile(new URL('./browser/fixtures/corridorkey/cfr-colors.webm', import.meta.url)));
		const sequence = { id: 'programme', rate: { num: 4, den: 1 } };
		const camera = createVideoSource({ id: 'camera', mimeType: 'video/webm', width: 1280, height: 720,
			contentSha256: digestBytes(videoBytes), sampleFrameCount: SAMPLE_RATE, sourceFrameCount: 4,
			frameRate: sequence.rate, videoCodec: 'vp9' });
		await sender.writeMediaAsset(camera.storageKey, new Blob([videoBytes], { type: 'video/webm' }));
		const dialogue = audioSource('dialogue', DIALOGUE);
		const ambience = audioSource('ambience', AMBIENCE);
		for (const [source, pcm] of [[dialogue, DIALOGUE], [ambience, AMBIENCE]] as const) {
			const writer = await sender.beginSourceWrite(source.storageKey, source);
			await writer.write([pcm]);
			await writer.commit();
		}
		const picture = createVideoClip({ id: 'picture', sourceId: camera.id, sequenceId: sequence.id,
			sequenceStartFrame: 1, sequenceFrameCount: 1, sourceInFrame: 1, sourceFrameCount: 1, avLinkId: 'camera-sync',
		}, { source: camera, sequence, projectSampleRate: SAMPLE_RATE });
		const sound = createAudioClip({ id: 'dialogue-clip', sourceId: dialogue.id, timelineStartFrame: ONE_PICTURE,
			durationFrames: ONE_PICTURE, avLinkId: 'camera-sync' });
		const room = createAudioClip({ id: 'room-clip', sourceId: ambience.id, timelineStartFrame: ONE_PICTURE * 3, durationFrames: ONE_PICTURE });
		const cue = createAudioClip({ id: 'room-bin-clip', sourceId: ambience.id, durationFrames: ONE_PICTURE, binItemId: 'room-bin-item' });
		const tracks = [
			createVideoTrack({ id: 'picture-track', clipIds: [picture.id], laneGroupId: 'camera-pair' }),
			createAudioTrack({ id: 'sound-track', clipIds: [sound.id], laneGroupId: 'camera-pair' }),
			createAudioTrack({ id: 'room-track', clipIds: [room.id] }),
		];
		const project = createSoundscaperProject({ id: 'recover-timeline-bin-marker', sampleRate: SAMPLE_RATE, primarySequenceId: sequence.id,
			sequences: [{ ...sequence, trackIds: tracks.map(track => track.id) }], sources: [camera, dialogue, ambience], clips: [picture, sound, room],
			tracks, projectBin: { clips: [cue] } });
		const runtime = createSoundscaperScapeNativeRuntime();
		const exported = await runtime.exportScapeProject(project, sender);
		assert.ok(exported.blob);
		const audioDamage = damage === 'missing-audio-bin-marker' || damage === 'competing-track-owner' || damage === 'competing-bin-owner';
		const markerSlot = audioDamage ? 1 : 0;
		const archive = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { clips: Record<string, unknown>[]; metadata: Record<string, unknown>;
				tracks: { clipIds: string[] }[]; sources: Record<string, unknown>[]; projectBin: { clips: Record<string, unknown>[] } };
			const target = raw.clips[markerSlot]!;
			if (damage === 'unrelated-metadata') raw.metadata.year = 2026;
			else if (damage === 'explicit-foreign-marker') target.binItemId = 'room-bin-item';
			else {
				delete target.binItemId;
				if (damage === 'invalid-picture-placement') target.sourceInFrame = 4;
				if (damage === 'bad-picture-digest') raw.sources[0]!.contentSha256 = 'f'.repeat(64);
				if (damage === 'competing-track-owner') raw.tracks[2]!.clipIds.push(sound.id);
				if (damage === 'competing-bin-owner') raw.projectBin.clips.push({ ...target, avLinkId: null, binItemId: 'competing-bin-item' });
				if (damage === 'competing-clip-id') raw.clips.push({ ...target, sourceInFrame: 2, binItemId: null });
			}
		});
		const result = await runtime.importScapeProject(archive, recipient, { recover: true });
		const reopened: unknown = await recipient.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(reopened.projectBin.clips[0], project.projectBin.clips[0]);
		assertPcmChannelsEqual(await readCustodyPcm(recipient, ambience), [AMBIENCE], 'the unaffected bed');
		const repairs = (result.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(change => change.path.endsWith('.binItemId')) ?? [];
		const restored = damage === 'missing-picture-bin-marker' || damage === 'missing-audio-bin-marker';
		if (restored || damage === 'unrelated-metadata') {
			assert.deepEqual(reopened.clips, project.clips);
			assert.deepEqual(reopened.tracks, project.tracks);
			assert.deepEqual(reopened.projectBin, project.projectBin);
			const linked = reopened.clips.filter(clip => clip.avLinkId === 'camera-sync');
			assert.deepEqual(linked.map(clip => {
				const timing = resolveRuntimeClipProjection(reopened, clip);
				return [timing.timelineStartFrame, timing.timelineEndFrame];
			}), [[ONE_PICTURE, ONE_PICTURE * 2], [ONE_PICTURE, ONE_PICTURE * 2]]);
			assertPcmChannelsEqual(await readCustodyPcm(recipient, dialogue), [DIALOGUE], 'the synchronized dialogue');
			const visuals = createProjectVisualService({ getProject: () => reopened, captureProject: () => reopened,
				assertProject: value => assert.equal(value, reopened), missingSourceIds: new Set(),
				sourceBuffers: new Map(), sourcePeaks: new Map(), waveformPcmWindows: new Map(), store: recipient,
				projectDurationFrames: () => SAMPLE_RATE, url: URL,
			});
			context.after(async () => { await visuals.dispose(); });
			const preview = await visuals.activateVideoSource(camera);
			assert.ok(preview?.mediaUrl);
			assert.deepEqual(new Uint8Array(await (await fetch(preview.mediaUrl)).arrayBuffer()), videoBytes);
			assert.ok(visuals.getClipVisualData(picture.id)?.available);
			const inputs: ReadonlyArray<{ kind: string; sourceId: string | null }> = createVideoExportPlan(reopened, { format: 'webm' }).inputs;
			assert.deepEqual(inputs.filter(({ kind }) => kind === 'video-source').map(({ sourceId }) => sourceId), [camera.id]);
		} else {
			assert.ok(reopened.clips.every(clip => clip.avLinkId === null));
			const pairedSource = reopened.clips.filter(clip => clip.sourceId === (audioDamage ? dialogue.id : camera.id));
			if (damage === 'competing-clip-id') assert.deepEqual(pairedSource, [{ ...picture, sourceInFrame: 2, avLinkId: null }]);
			else assert.deepEqual(pairedSource, []);
			if (damage === 'competing-bin-owner') assert.equal(reopened.projectBin.clips.find(clip => clip.id === sound.id)?.binItemId, 'competing-bin-item');
		}
		assert.deepEqual(repairs.map(({ path, reasonCode }) => [path, reasonCode]), restored ? [[`clips[${String(markerSlot)}].binItemId`, 'data-reset']] : []);
	});
}

function audioSource(id: string, pcm: Float32Array) {
	const framed = Buffer.alloc(4 + pcm.byteLength);
	framed.writeUInt32LE(pcm.length);
	for (const [index, sample] of pcm.entries()) framed.writeFloatLE(sample, 4 + index * 4);
	return createAudioSource({ id, sampleRate: SAMPLE_RATE, channelCount: 1, frameCount: pcm.length,
		contentSha256: createHash('sha256').update(framed).digest('hex') });
}

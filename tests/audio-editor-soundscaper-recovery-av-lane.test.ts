/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { attachExternalMedia } from '../src/common/editor/desktop-external-media.ts';
import { createAudioClip, createAudioSource, createAudioTrack, createVideoClip, createVideoSource, createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { resolveRuntimeClipProjection } from '../src/common/editor/runtime-clip-projection.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { canonicalMediaContentBlob } from '../src/common/media/content-digest.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { rewriteScapeManifest, rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;
const SPAN = SAMPLE_RATE / 4;
const GROUP = 'synchronized-lanes';
const LINK = 'original-sync-link';

for (const damage of ['unrelated-metadata', 'missing-audio-lane', 'missing-video-lane', 'missing-two-independent-lanes', 'conflicting-lane',
	'no-saved-lane', 'missing-link-member', 'competing-link-member', 'misaligned-ranges', 'bad-picture-body', 'bad-audio-body',
	'external-picture'] as const) {
	void test(`A real Recover Copy preserves exact synchronized lanes only with complete evidence after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const receiver = createSoundscaperEphemeralProjectStore();
		context.after(async () => { try { await sender.close(); } finally { await receiver.close(); } });
		const pictureBytes = Uint8Array.from(await readFile(new URL('./browser/fixtures/corridorkey/cfr-colors.webm', import.meta.url)));
		const pictureDigest = digestBytes(pictureBytes);
		const external = damage === 'external-picture';
		const managedPicture = createVideoSource({ id: 'camera-source', mimeType: 'video/webm', width: 1280, height: 720,
			contentSha256: pictureDigest, sampleFrameCount: SAMPLE_RATE, sourceFrameCount: 4, frameRate: { num: 4, den: 1 }, videoCodec: 'vp9' });
		const picture = external ? attachExternalMedia(managedPicture,
			{ reference: 'external-camera', byteLength: pictureBytes.byteLength, sha256: pictureDigest }, 'video') : managedPicture;
		await sender.writeMediaAsset(picture.storageKey, new Blob([pictureBytes], { type: picture.mimeType }));
		const audio = await Promise.all(['dialogue', 'room-tone'].map(async (id, index) => {
			const pcm = createFixtureSamples(SPAN, (frame) => frame === 0 ? -0 : ((frame * (index + 3)) % 97 - 48) / 64);
			const packet = new DataView(new ArrayBuffer(4 + pcm.byteLength));
			packet.setUint32(0, pcm.length, true);
			for (const [frame, sample] of pcm.entries()) packet.setFloat32(4 + frame * 4, sample, true);
			const source = createAudioSource({ id: `${id}-source`, sampleRate: SAMPLE_RATE, channelCount: 1, frameCount: pcm.length,
				contentSha256: digestBytes(new Uint8Array(packet.buffer)) });
			const writer = await sender.beginSourceWrite(source.storageKey, source);
			await writer.write([pcm]);
			await writer.commit();
			const clip = createAudioClip({ id: `${id}-clip`, sourceId: source.id, durationFrames: pcm.length,
				timelineStartFrame: index === 0 ? SPAN : 3 * SPAN, avLinkId: index === 0 ? LINK : null });
			const track = createAudioTrack({ id: `${id}-track`, clipIds: [clip.id], laneGroupId: index === 0 ? GROUP : null });
			return { pcm, source, clip, track };
		}));
		const [dialogue, roomTone] = audio;
		assert.ok(dialogue && roomTone);
		const sequence = { id: 'programme', rate: { num: 4, den: 1 } };
		const camera = createVideoClip({ id: 'camera-clip', sourceId: picture.id, sequenceId: sequence.id,
			sequenceStartFrame: 1, sequenceFrameCount: 1, sourceInFrame: 1, sourceFrameCount: 1, avLinkId: LINK,
		}, { source: picture, sequence, projectSampleRate: SAMPLE_RATE });
		const video = createVideoTrack({ id: 'camera-track', clipIds: [camera.id], laneGroupId: GROUP });
		const twoLanes = damage === 'missing-two-independent-lanes';
		const roomLink = 'room-sync-link';
		const roomGroup = 'room-synchronized-lanes';
		const roomCamera = createVideoClip({ id: 'room-camera-clip', sourceId: picture.id, sequenceId: sequence.id,
			sequenceStartFrame: 3, sequenceFrameCount: 1, sourceInFrame: 3, sourceFrameCount: 1, avLinkId: roomLink,
		}, { source: picture, sequence, projectSampleRate: SAMPLE_RATE });
		const roomVideo = createVideoTrack({ id: 'room-camera-track', clipIds: [roomCamera.id], laneGroupId: roomGroup });
		const roomAudio = twoLanes ? createAudioClip({ ...roomTone.clip, avLinkId: roomLink }) : roomTone.clip;
		const roomTrack = twoLanes ? createAudioTrack({ ...roomTone.track, laneGroupId: roomGroup }) : roomTone.track;
		const tracks = [video, dialogue.track, ...(twoLanes ? [roomVideo] : []), roomTrack];
		const clips = [camera, dialogue.clip, ...(twoLanes ? [roomCamera] : []), roomAudio];
		const project = createSoundscaperProject({ id: 'recover-saved-lane-group', sampleRate: SAMPLE_RATE, primarySequenceId: sequence.id,
			sequences: [{ ...sequence, trackIds: tracks.map(({ id }) => id) }],
			tracks, clips,
			sources: [picture, dialogue.source, roomTone.source], selection: { startFrame: SPAN, endFrame: 2 * SPAN,
				trackIds: [video.id, dialogue.track.id], clipIds: [camera.id, dialogue.clip.id] },
		});
		const runtime = createSoundscaperScapeNativeRuntime();
		const exported = await runtime.exportScapeProject(project, sender, { externalMedia: external });
		assert.ok(exported.blob);
		const document = await rewriteScapeProjectDocument(exported.blob, (value: unknown) => {
			const saved = value as { metadata: Record<string, unknown>; tracks: Record<string, unknown>[]; clips: Record<string, unknown>[] };
			if (damage === 'unrelated-metadata') saved.metadata.year = 2026;
			else if (damage === 'missing-video-lane') delete saved.tracks[0]!.laneGroupId;
			else if (damage === 'conflicting-lane') saved.tracks[1]!.laneGroupId = 'conflicting-lanes';
			else delete saved.tracks[1]!.laneGroupId;
			if (twoLanes) delete saved.tracks[2]!.laneGroupId;
			if (damage === 'no-saved-lane') delete saved.tracks[0]!.laneGroupId;
			if (damage === 'missing-link-member') saved.clips[1]!.avLinkId = null;
			if (damage === 'competing-link-member') saved.clips[2]!.avLinkId = LINK;
			if (damage === 'misaligned-ranges') saved.clips[1]!.timelineStartFrame = SPAN + 1;
		});
		const missingSource = damage === 'bad-picture-body' ? picture.id : damage === 'bad-audio-body' ? dialogue.source.id : null;
		const damaged = missingSource ? await rewriteScapeManifest(document, (value: unknown) => {
			const { assets } = value as { assets: { sourceId: string; sha256: string }[] };
			const asset = assets.find(({ sourceId }) => sourceId === missingSource);
			assert.ok(asset);
			asset.sha256 = 'f'.repeat(64);
		}) : document;
		let resolvedOriginals = 0;
		const recovered = await runtime.importScapeProject(damaged, receiver, { recover: true,
			resolveExternalMedia: () => {
				assert.ok(external);
				resolvedOriginals += 1;
				return Promise.resolve(new Blob([pictureBytes], { type: picture.mimeType }));
			},
		});
		assert.equal(resolvedOriginals, external ? 1 : 0);
		const reopened: unknown = await receiver.loadProject(recovered.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(reopened.clips.find(({ id }) => id === roomTone.clip.id), roomAudio);
		for (const { source, pcm } of audio) {
			if (source.id !== missingSource) assertPcmChannelsEqual(await readCustodyPcm(receiver, source), [pcm], source.id);
		}
		if (!external && picture.id !== missingSource) {
			const body = canonicalMediaContentBlob(await receiver.loadMediaAsset(picture.storageKey));
			assert.deepEqual(new Uint8Array(await body.arrayBuffer()), pictureBytes);
		}
		const laneRepairs = (recovered.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(({ path }) => /^tracks\[\d+\]\.laneGroupId$/u.test(path)) ?? [];
		const restoredSlots = twoLanes ? [1, 2] : damage === 'missing-audio-lane' ? [1] : damage === 'missing-video-lane' ? [0] : [];
		if (restoredSlots.length === 0 && damage !== 'unrelated-metadata') {
			assert.ok(reopened.tracks.every(track => track.laneGroupId === null));
			assert.ok(reopened.clips.every(clip => clip.avLinkId === null));
			assert.deepEqual(laneRepairs, []);
			return;
		}
		assert.deepEqual(reopened.tracks, project.tracks);
		assert.deepEqual(reopened.clips, project.clips);
		assert.deepEqual(reopened.selection, project.selection);
		assert.deepEqual(reopened.clips.filter(clip => clip.avLinkId === LINK).map(clip => {
			const { timelineStartFrame, timelineEndFrame } = resolveRuntimeClipProjection(reopened, clip);
			return [timelineStartFrame, timelineEndFrame];
		}), [[SPAN, 2 * SPAN], [SPAN, 2 * SPAN]]);
		assert.deepEqual(laneRepairs.map(({ path, reasonCode }) => [path, reasonCode]),
			restoredSlots.map(slot => [`tracks[${String(slot)}].laneGroupId`, 'data-reset']));
		const edited = applySoundscaperProjectCommand(reopened, { type: 'clip/remove', clipId: camera.id });
		assert.deepEqual(edited.clips, project.clips.slice(2));
	});
}

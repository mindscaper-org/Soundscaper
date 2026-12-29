/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack, createVideoClip, createVideoSource, createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { canonicalMediaContentBlob } from '../src/common/media/content-digest.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;
const FPS = 4;
const SPAN = SAMPLE_RATE / FPS;
const PAIR_COUNT = 24;
const DAMAGED_PAIR = 11;

for (const damage of ['unrelated-metadata', 'conflicting-lane', 'crossed-ownership'] as const) {
	void test(`Recover Copy admits independent saved media lane pairs together after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const receiver = createSoundscaperEphemeralProjectStore();
		context.after(async () => { try { await sender.close(); } finally { await receiver.close(); } });
		const pictureBytes = Uint8Array.from(await readFile(new URL('./browser/fixtures/corridorkey/cfr-colors.webm', import.meta.url)));
		const picture = createVideoSource({ id: 'camera', mimeType: 'video/webm', width: 1280, height: 720,
			contentSha256: digestBytes(pictureBytes), sampleFrameCount: SAMPLE_RATE, sourceFrameCount: FPS,
			frameRate: { num: FPS, den: 1 }, videoCodec: 'vp9' });
		const pcm = createFixtureSamples(SPAN, (frame) => frame === 0 ? -0 : (frame % 89 - 44) / 64);
		const packet = new DataView(new ArrayBuffer(4 + pcm.byteLength));
		packet.setUint32(0, pcm.length, true);
		for (const [frame, sample] of pcm.entries()) packet.setFloat32(4 + frame * 4, sample, true);
		const dialogue = createAudioSource({ id: 'dialogue', sampleRate: SAMPLE_RATE, channelCount: 1, frameCount: pcm.length,
			contentSha256: digestBytes(new Uint8Array(packet.buffer)) });
		const writer = await sender.beginSourceWrite(dialogue.storageKey, dialogue);
		await writer.write([pcm]);
		await writer.commit();
		await sender.writeMediaAsset(picture.storageKey, new Blob([pictureBytes], { type: picture.mimeType }));

		const sequence = { id: 'programme', rate: { num: FPS, den: 1 } };
		const pairs = createFixtureArray(PAIR_COUNT, (index) => {
			const laneGroupId = `synchronized-${String(index)}`;
			const avLinkId = `linked-${String(index)}`;
			const video = createVideoClip({
				id: `picture-clip-${String(index)}`, sourceId: picture.id, sequenceId: sequence.id, avLinkId,
				sequenceStartFrame: index * 2, sequenceFrameCount: 1, sourceInFrame: 1, sourceFrameCount: 1,
			}, { source: picture, sequence, projectSampleRate: SAMPLE_RATE });
			const audio = createAudioClip({ id: `dialogue-clip-${String(index)}`, sourceId: dialogue.id,
				timelineStartFrame: index * 2 * SPAN, durationFrames: SPAN, avLinkId });
			return {
				tracks: [createVideoTrack({ id: `picture-${String(index)}`, clipIds: [video.id], laneGroupId }),
					createAudioTrack({ id: `dialogue-${String(index)}`, clipIds: [audio.id], laneGroupId })],
				clips: [video, audio],
			};
		});
		const tracks = pairs.flatMap(pair => pair.tracks);
		const clips = pairs.flatMap(pair => pair.clips);
		const project = createSoundscaperProject({ id: 'recovery-lane-group-batch', sampleRate: SAMPLE_RATE, primarySequenceId: sequence.id,
			sequences: [{ ...sequence, trackIds: tracks.map(({ id }) => id) }], tracks, clips, sources: [picture, dialogue] });
		const runtime = createSoundscaperScapeNativeRuntime();
		const saved = await runtime.exportScapeProject(project, sender);
		assert.ok(saved.blob);
		const damaged = await rewriteScapeProjectDocument(saved.blob, (value: unknown) => {
			const document = value as { metadata: Record<string, unknown>; tracks: Record<string, unknown>[] };
			document.metadata.year = 2026;
			if (damage === 'conflicting-lane') document.tracks[DAMAGED_PAIR * 2 + 1]!.laneGroupId = 'conflicting-lane';
			if (damage === 'crossed-ownership') {
				const left = document.tracks[DAMAGED_PAIR * 2 + 1]!;
				const right = document.tracks[(DAMAGED_PAIR + 1) * 2 + 1]!;
				[left.laneGroupId, right.laneGroupId] = [right.laneGroupId, left.laneGroupId];
			}
		});

		const damagedPairs = new Set(damage === 'unrelated-metadata' ? [] : damage === 'conflicting-lane' ? [DAMAGED_PAIR] : [DAMAGED_PAIR, DAMAGED_PAIR + 1]);
		const expectedGroups = PAIR_COUNT - damagedPairs.size;
		let partialLaneClones = 0;
		const clone = structuredClone;
		globalThis.structuredClone = function <Value>(value: Value, options?: StructuredSerializeOptions): Value {
			const candidate = value as { tracks?: { laneGroupId?: string | null }[]; clips?: unknown[] } | null;
			if (candidate?.tracks?.length === tracks.length && candidate.clips?.length === 0) {
				const present = candidate.tracks.filter(({ laneGroupId }) => typeof laneGroupId === 'string').length;
				if (present > 0 && present < expectedGroups * 2) partialLaneClones += 1;
			}
			return clone(value, options);
		};
		let recovered;
		try { recovered = await runtime.importScapeProject(damaged, receiver, { recover: true }); }
		finally { globalThis.structuredClone = clone; }
		const reopened: unknown = await receiver.loadProject(recovered.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(reopened.tracks.map(track => ({ id: track.id, laneGroupId: track.laneGroupId,
			clipIds: 'clipIds' in track ? track.clipIds : undefined })), project.tracks.map((track, index) => ({
			id: track.id, laneGroupId: damagedPairs.has(Math.floor(index / 2)) ? null : track.laneGroupId,
			clipIds: 'clipIds' in track ? track.clipIds : undefined,
		})));
		assert.deepEqual(reopened.clips, project.clips.map((clip, index) =>
			damagedPairs.has(Math.floor(index / 2)) ? { ...clip, avLinkId: null } : clip));
		assertPcmChannelsEqual(await readCustodyPcm(receiver, dialogue), [pcm], dialogue.id);
		const originalPicture = canonicalMediaContentBlob(await receiver.loadMediaAsset(picture.storageKey));
		assert.deepEqual(new Uint8Array(await originalPicture.arrayBuffer()), pictureBytes);
		const changes = (recovered.recoveryChanges as readonly ProjectRecoveryChange[] | undefined) ?? [];
		const refusedGroups = [...damagedPairs].map(index => `tracks.laneGroupId[synchronized-${String(index)}]`);
		if (damage === 'conflicting-lane') refusedGroups.push('tracks.laneGroupId[conflicting-lane]');
		assert.deepEqual(changes.filter(({ path }) => path.startsWith('tracks.laneGroupId')).map(({ path }) => path), refusedGroups);
		context.diagnostic(`${String(partialLaneClones)} full-track cloned drafts with partially restored lane groups`);
		if (damage !== 'crossed-ownership') assert.equal(partialLaneClones, 0);
	});
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack, createVideoClip, createVideoSource, createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { resolveSequenceTimingView, sequenceTimecodeLabelAtSample } from '../src/common/editor/sequence-timing-model.ts';
import { createVideoExportPlan } from '../src/common/editor/video-export.js';
import { digestBytes } from '../src/common/media/bytes.ts';
import { canonicalMediaContentBlob } from '../src/common/media/content-digest.ts';
import { createSoundscaperProject, validateSoundscaperProject, type SoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

for (const damage of ['unrelated-metadata', 'fixed-rate-drop-frame', 'valid-drop-clock', 'drop-capable-clock', 'invalid-rate',
	'invalid-timecode', 'duplicate-sequence-id', 'missing-sequence-name', 'missing-sequence-name-drop-clock',
	'missing-sequence-name-and-metadata', 'missing-sequence-name-drop-clock-and-metadata',
	'explicit-invalid-sequence-name', 'missing-sequence-name-invalid-rate', 'missing-sequence-name-conflicting-owner',
	'missing-sequence-name-duplicate', 'missing-sequence-name-unverified-picture'] as const) {
	void test(`Archive Recover Copy reopens the secondary edit after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const recipient = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); await recipient.close(); });
		const bytes = Uint8Array.from(await readFile(new URL('./browser/fixtures/corridorkey/cfr-colors.webm', import.meta.url)));
		const sourceRate = { num: 4, den: 1 };
		const primaryId = 'opening';
		const alternateId = 'alternate';
		const dropCapable = damage === 'drop-capable-clock' || damage === 'valid-drop-clock' || damage.includes('name-drop-clock');
		const damagedMetadata = damage === 'unrelated-metadata' || damage === 'valid-drop-clock' || damage.endsWith('and-metadata');
		const sequenceRate = dropCapable ? { num: 30_000, den: 1_001 } : sourceRate;
		const entries = await Promise.all([primaryId, alternateId].map(async (id, index) => {
			const video = createVideoSource({ id: `${id}-camera`, name: `${id}.webm`, mimeType: 'video/webm', width: 1280, height: 720,
				contentSha256: digestBytes(bytes), sampleFrameCount: 48_000, sourceFrameCount: 4, frameRate: sourceRate, videoCodec: 'vp9' });
			await sender.writeMediaAsset(video.storageKey, new Blob([bytes], { type: 'video/webm' }));
			const audio = createAudioSource({ id: `${id}-sound`, frameCount: 192, sampleRate: 48_000, channelCount: 1 });
			const pcm = createFixtureSamples(192, (frame) => frame === 0 ? -0 : ((frame * (index + 3)) % 97 - 48) / 64);
			const writer = await sender.beginSourceWrite(audio.storageKey, audio);
			await writer.write([pcm]);
			await writer.commit();
			const sequence = { id, name: index ? 'Alternate scene' : 'Opening scene', rate: index ? sequenceRate : sourceRate,
				dropFrame: index === 1 && dropCapable,
				startTimecode: { negative: false, hours: index ? 2 : 1, minutes: 3, seconds: 4, frames: 1 } };
			const picture = createVideoClip({ id: `${id}-picture`, sourceId: video.id, sequenceId: id,
				sequenceStartFrame: index * 3, sequenceFrameCount: 1, sourceInFrame: index, sourceFrameCount: 1,
			}, { source: video, sequence, projectSampleRate: 48_000 });
			const sound = createAudioClip({ id: `${id}-audio`, sourceId: audio.id, durationFrames: pcm.length, timelineStartFrame: index * 36_000 });
			const videoTrack = createVideoTrack({ id: `${id}-video-track`, clipIds: [picture.id] });
			const audioTrack = createAudioTrack({ id: `${id}-audio-track`, clipIds: [sound.id] });
			return { video, audio, pcm, picture, sound, videoTrack, audioTrack,
				sequence: { ...sequence, trackIds: [videoTrack.id, audioTrack.id] } };
		}));
		const project = createSoundscaperProject({ id: 'alternate-sequence-recovery', primarySequenceId: primaryId,
			sources: entries.flatMap(({ video, audio }) => [video, audio]), clips: entries.flatMap(({ picture, sound }) => [picture, sound]),
			tracks: entries.flatMap(({ videoTrack, audioTrack }) => [videoTrack, audioTrack]), sequences: entries.map(({ sequence }) => sequence),
		});
		const inventory = (value: SoundscaperProject): readonly (string | null)[] => {
			const inputs: ReadonlyArray<{ kind: string; sourceId: string | null }> = createVideoExportPlan(value, { format: 'webm' }).inputs;
			return inputs.filter(({ kind }) => kind === 'video-source').map(({ sourceId }) => sourceId);
		};
		assert.deepEqual(inventory(project), ['opening-camera', 'alternate-camera']);
		const originalClock = resolveSequenceTimingView(project, alternateId);
		const originalLabel = sequenceTimecodeLabelAtSample(originalClock, 12_000, 48_000);
		if (!dropCapable) assert.equal(originalLabel, '02:03:04:02');
		const runtime = createSoundscaperScapeNativeRuntime();
		const exported = await runtime.exportScapeProject(project, sender);
		assert.ok(exported.blob);
		const archive = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { sequences: Record<string, unknown>[]; metadata: Record<string, unknown>; sources: Record<string, unknown>[] };
			if (damagedMetadata) raw.metadata.year = 2026;
			if (damage !== 'unrelated-metadata' && damage !== 'valid-drop-clock') {
				const alternate = raw.sequences[1]!;
				if (damage === 'duplicate-sequence-id' || damage === 'missing-sequence-name-duplicate') {
					raw.sequences.push({ ...alternate, name: 'Another eligible sequence' });
				}
				if (damage.startsWith('missing-sequence-name')) delete alternate.name;
				else if (damage === 'explicit-invalid-sequence-name') alternate.name = 0;
				else delete alternate.dropFrame;
				if (damage === 'invalid-rate' || damage === 'missing-sequence-name-invalid-rate') alternate.rate = { num: 4, den: 0 };
				if (damage === 'invalid-timecode') alternate.startTimecode = { ...originalClock.startTimecode, frames: 4 };
				if (damage === 'missing-sequence-name-conflicting-owner') {
					const opening = raw.sequences[0]!;
					assert.ok(Array.isArray(opening.trackIds));
					opening.trackIds.push(entries[1]!.videoTrack.id);
				}
				if (damage === 'missing-sequence-name-unverified-picture') raw.sources[2]!.contentSha256 = 'f'.repeat(64);
			}
		});
		const recovered = await runtime.importScapeProject(archive, recipient, { recover: true });
		const reopened: unknown = await recipient.loadProject(recovered.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		const reports = (recovered.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(({ path }) => path.endsWith('.dropFrame') || path.endsWith('.name')) ?? [];
		for (const { audio, pcm } of entries) {
			const available: SoundscaperProject['sources'][number] | undefined = reopened.sources.find(source => source.id === audio.id);
			assert.ok(available?.kind === 'audio');
			const stored: number[] = [];
			for await (const chunk of recipient.readSourceChunks(available.storageKey)) stored.push(...chunk.channels[0]!);
			assert.deepEqual(stored, [...pcm]);
		}
		const independent = entries[0]!.video;
		assert.deepEqual(new Uint8Array(await canonicalMediaContentBlob(await recipient.loadMediaAsset(independent.storageKey)).arrayBuffer()), bytes);
		assert.equal(reopened.primarySequenceId, primaryId);
		assert.deepEqual(reopened.clips.find(({ id }) => id === entries[0]!.picture.id), project.clips[0]);
		if (damage === 'drop-capable-clock' || damage === 'invalid-rate' || damage === 'invalid-timecode' || damage === 'explicit-invalid-sequence-name'
			|| damage === 'missing-sequence-name-invalid-rate' || damage === 'missing-sequence-name-conflicting-owner'
			|| damage === 'missing-sequence-name-unverified-picture') {
			assert.deepEqual(reopened.sequences.map(({ id }) => id), [primaryId]);
			assert.deepEqual(inventory(reopened), [independent.id]);
			assert.deepEqual(reports, []);
			return;
		}
		assert.deepEqual(inventory(reopened), ['opening-camera', 'alternate-camera']);
		const restoredName = damage.startsWith('missing-sequence-name') && damage !== 'missing-sequence-name-duplicate';
		const alternateName = damage === 'duplicate-sequence-id' || damage === 'missing-sequence-name-duplicate' ? 'Another eligible sequence'
			: restoredName ? alternateId : project.sequences[1]!.name;
		assert.deepEqual(reopened.sequences, [project.sequences[0], { ...project.sequences[1], name: alternateName }]);
		assert.deepEqual(reopened.clips, project.clips);
		if (restoredName && damagedMetadata) {
			assert.deepEqual(reopened.metadata, project.metadata);
			assert.deepEqual(reopened.tracks, project.tracks);
			assert.deepEqual(reopened.mixer, project.mixer);
		}
		assert.equal(sequenceTimecodeLabelAtSample(resolveSequenceTimingView(reopened, alternateId), 12_000, 48_000), originalLabel);
		assert.deepEqual(new Uint8Array(await canonicalMediaContentBlob(await recipient.loadMediaAsset(entries[1]!.video.storageKey)).arrayBuffer()), bytes);
		assert.deepEqual(reports.map(({ path, reasonCode }) => [path, reasonCode]), restoredName ? [['sequences[1].name', 'data-reset']]
			: damage === 'fixed-rate-drop-frame' ? [['sequences[1].dropFrame', 'data-reset']] : []);
	});
}

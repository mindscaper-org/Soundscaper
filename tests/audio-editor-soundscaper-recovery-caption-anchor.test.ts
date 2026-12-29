/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { stagedCaptionDocument } from '../src/common/editor/controller/export/internal/video/video-export-captions.ts';
import { createAudioClip, createAudioSource, createAudioTrack, createLabelTrack, createVideoClip, createVideoSource, createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { createVideoExportPlan } from '../src/common/editor/video-export.js';
import { canonicalMediaContentBlob } from '../src/common/media/content-digest.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { createSoundscaperProject, validateSoundscaperProject, type SoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

for (const damage of ['unrelated-metadata', 'sample-anchor', 'musical-anchor', 'competing-anchors', 'invalid-beat', 'changed-tempo',
	'changed-sample-rate', 'duplicate-label-id', 'competing-track-owner', 'explicit-invalid-anchor'] as const) {
	void test(`Archive Recover Copy preserves exact staged caption timing after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const recipient = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); await recipient.close(); });
		const bytes = Uint8Array.from(await readFile(new URL('./browser/fixtures/corridorkey/cfr-colors.webm', import.meta.url)));
		const rate = { num: 4, den: 1 };
		const video = createVideoSource({ id: 'camera', mimeType: 'video/webm', width: 1280, height: 720,
			contentSha256: digestBytes(bytes), sampleFrameCount: 48_000, sourceFrameCount: 4, frameRate: rate, videoCodec: 'vp9' });
		await sender.writeMediaAsset(video.storageKey, new Blob([bytes], { type: 'video/webm' }));
		const pcm = createFixtureSamples(48_000, (index) => ((index * 17) % 97 - 48) / 64);
		const audio = createAudioSource({ id: 'dialogue', frameCount: pcm.length, sampleRate: 48_000, channelCount: 1 });
		const writer = await sender.beginSourceWrite(audio.storageKey, audio);
		await writer.write([pcm]);
		await writer.commit();
		const sequence = { id: 'scene', rate };
		const picture = createVideoClip({ id: 'picture', sourceId: video.id, sequenceId: sequence.id, sequenceStartFrame: 0,
			sequenceFrameCount: 4, sourceInFrame: 0, sourceFrameCount: 4 }, { source: video, sequence, projectSampleRate: 48_000 });
		const sound = createAudioClip({ id: 'speech', sourceId: audio.id, durationFrames: pcm.length });
		const primary = createLabelTrack({ id: 'captions-main', name: 'Dialogue captions', labels: [
			{ id: 'cue-sample', title: 'Send the cue.', anchor: 'sample', color: 'green', startFrame: 4_800, endFrame: 16_800 },
			{ id: 'cue-beat', title: 'Hold for playback.', anchor: 'musical', color: 'violet', startBeat: { num: 1, den: 1 }, endBeat: { num: 3, den: 2 } },
		] });
		const alternate = createLabelTrack({ id: 'captions-alternate', name: 'Descriptive captions', labels: [
			{ id: 'cue-description', title: '[Room tone]', startFrame: 2_400, endFrame: 9_600 },
		] });
		const tracks = [createVideoTrack({ id: 'picture-track', clipIds: [picture.id] }), createAudioTrack({ id: 'sound-track', clipIds: [sound.id] }), primary, alternate];
		const project = createSoundscaperProject({ id: 'recover-caption-anchor', primarySequenceId: sequence.id, sources: [video, audio], clips: [picture, sound],
			tracks, sequences: [{ ...sequence, trackIds: tracks.map(({ id }) => id) }, { id: 'other-scene', rate, trackIds: [] }],
			tempoMap: { mode: 'musical', events: [{ id: 'initial-tempo', beat: { num: 0, den: 1 }, bpm: { num: 100, den: 1 } }] } });
		const staged = async (value: SoundscaperProject, trackId: string): Promise<string> => {
			const plan = createVideoExportPlan(value, { format: 'mp4', captions: { trackId, mux: true, sidecar: 'srt' } });
			const blob = stagedCaptionDocument(plan, value, 48_000);
			assert.ok(blob);
			return blob.text();
		};
		const originalCaptions = await staged(project, primary.id);
		assert.match(originalCaptions, /00:00:00,100 --> 00:00:00,350\r?\nSend the cue\./u);
		assert.match(originalCaptions, /00:00:00,600 --> 00:00:00,900\r?\nHold for playback\./u);
		const originalAlternate = await staged(project, alternate.id);
		const runtime = createSoundscaperScapeNativeRuntime();
		const exported = await runtime.exportScapeProject(project, sender);
		assert.ok(exported.blob);
		const targetIsMusical = damage === 'musical-anchor' || damage === 'changed-tempo' || damage === 'invalid-beat';
		const archive = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { tracks: { labels: Record<string, unknown>[] }[]; metadata: Record<string, unknown>;
				sequences: { trackIds: string[] }[]; sampleRate: number; tempoMap: { events: Record<string, unknown>[] } };
			if (damage === 'unrelated-metadata') raw.metadata.year = 2026;
			else {
				const labels = raw.tracks[2]!.labels;
				const label = labels[targetIsMusical ? 1 : 0]!;
				if (damage === 'duplicate-label-id') labels.push({ ...label, title: 'Alternative cue.', startFrame: 6_000 });
				delete label.anchor;
				if (damage === 'competing-anchors') { label.startBeat = { num: 1, den: 1 }; label.endBeat = { num: 3, den: 2 }; }
				if (damage === 'invalid-beat') label.endBeat = { num: 3, den: 0 };
				if (damage === 'changed-tempo') raw.tempoMap.events[0]!.bpm = { num: 100, den: 0 };
				if (damage === 'changed-sample-rate') raw.sampleRate = 0;
				if (damage === 'competing-track-owner') raw.sequences[1]!.trackIds.push(primary.id);
				if (damage === 'explicit-invalid-anchor') label.anchor = 'unknown';
			}
		});
		const result = await runtime.importScapeProject(archive, recipient, { recover: true });
		const reopened: unknown = await recipient.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(reopened.clips, project.clips);
		const stored: number[] = [];
		for await (const chunk of recipient.readSourceChunks(audio.storageKey)) stored.push(...chunk.channels[0]!);
		assert.deepEqual(stored, [...pcm]);
		assert.deepEqual(new Uint8Array(await canonicalMediaContentBlob(await recipient.loadMediaAsset(video.storageKey)).arrayBuffer()), bytes);
		assert.equal(await staged(reopened, alternate.id), originalAlternate);
		const captions = await staged(reopened, primary.id);
		const reports = (result.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(({ path }) => path.endsWith('.anchor')) ?? [];
		if (damage !== 'unrelated-metadata' && damage !== 'sample-anchor' && damage !== 'musical-anchor') {
			assert.equal(captions.includes(targetIsMusical ? 'Hold for playback.' : 'Send the cue.'), false);
			assert.ok(captions.includes(targetIsMusical ? 'Send the cue.' : 'Hold for playback.'));
			if (damage === 'duplicate-label-id') assert.match(captions, /00:00:00,125 --> 00:00:00,350\r?\nAlternative cue\./u);
			assert.deepEqual(reports, []);
			return;
		}
		assert.equal(captions, originalCaptions);
		assert.deepEqual(reopened.tracks, project.tracks);
		assert.deepEqual(reports.map(({ path, reasonCode }) => [path, reasonCode]), damage === 'unrelated-metadata'
			? [] : [[`tracks[2].labels[${targetIsMusical ? '1' : '0'}].anchor`, 'data-reset']]);
	});
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack, createLabelTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { rewriteScapeManifest, rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

for (const damage of ['unrelated-metadata', 'missing-label-type', 'missing-label-and-audio-type', 'conflicting-sequence',
	'explicit-type', 'contradictory-media-fields', 'invalid-label-extent', 'missing-label-and-bad-guide',
	'conflicting-sequence-and-bad-guide', 'missing-empty-label-type', 'missing-empty-label-and-bad-guide',
	'conflicting-sequence-empty-label-and-bad-guide'] as const) {
	void test(`Recover Copy preserves verified caption tracks after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); });
		const { archive, store, controller, render } = await audioRenderCustody(context);
		const pcm = createFixtureSamples(64, (frame) => frame % 4 === 0 ? -0 : 0.375);
		const source = createAudioSource({ id: 'dialogue-source', sampleRate: 48_000, frameCount: pcm.length, channelCount: 1 });
		const writer = await sender.beginSourceWrite(source.storageKey, source);
		await writer.write([pcm]);
		await writer.commit();
		const clip = createAudioClip({ id: 'dialogue-clip', sourceId: source.id, durationFrames: pcm.length });
		const audio = createAudioTrack({ id: 'dialogue', clipIds: [clip.id] });
		const damagedGuide = damage.endsWith('bad-guide');
		const guide = createAudioSource({ id: 'guide-source', sampleRate: 48_000, frameCount: pcm.length, channelCount: 1 });
		const guideClip = createAudioClip({ id: 'guide-clip', sourceId: guide.id, durationFrames: pcm.length });
		const guideTrack = createAudioTrack({ id: 'guide', clipIds: [guideClip.id] });
		if (damagedGuide) {
			const guideWriter = await sender.beginSourceWrite(guide.storageKey, guide);
			await guideWriter.write([new Float32Array(pcm.length).fill(0.75)]);
			await guideWriter.commit();
		}
		const emptyCaptions = damage.includes('empty-label');
		const captions = createLabelTrack({ id: 'captions', color: 'blue', name: 'Dialogue captions', height: 108, labels: emptyCaptions ? [] : [
			{ id: 'absolute', title: 'First <cue>', color: 'green', startFrame: 0, endFrame: 12_000 },
			{ id: 'musical', title: 'Second & last', color: 'red', anchor: 'musical',
				startBeat: { num: 3, den: 1 }, endBeat: { num: 5, den: 1 } },
		] });
		const project = createSoundscaperProject({ id: 'missing-caption-track-type', sampleRate: 48_000,
			sources: damagedGuide ? [source, guide] : [source], clips: damagedGuide ? [clip, guideClip] : [clip],
			tracks: damagedGuide ? [audio, captions, guideTrack] : [audio, captions], primarySequenceId: 'programme',
			sequences: [{ id: 'programme', trackIds: [audio.id, captions.id, ...(damagedGuide ? [guideTrack.id] : [])] }, { id: 'alternate', trackIds: [] }],
			tempoMap: { mode: 'musical', events: [
				{ id: 'initial-tempo', beat: { num: 0, den: 1 }, bpm: { num: 120, den: 1 } },
				{ id: 'tempo-change', beat: { num: 4, den: 1 }, bpm: { num: 60, den: 1 } },
			] },
		});
		await sender.saveProject(project);
		const exported = await archive.exportScapeProject(project, sender);
		assert.ok(exported.blob);
		const edited = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { tracks: (Record<string, unknown> & { labels: Record<string, unknown>[] })[];
				sequences: { trackIds: string[] }[]; metadata: Record<string, unknown> };
			const captionTrack = raw.tracks[1]!;
			if (damage === 'unrelated-metadata') {
				raw.metadata.year = 2026;
				return;
			}
			if (damage === 'explicit-type') captionTrack.type = null;
			else delete captionTrack.type;
			if (damage === 'missing-label-and-audio-type') delete raw.tracks[0]!.type;
			if (damage.startsWith('conflicting-sequence')) raw.sequences[1]!.trackIds.push(captions.id);
			if (damage === 'contradictory-media-fields') captionTrack.clipIds = [clip.id];
			if (damage === 'invalid-label-extent') captionTrack.labels[0]!.endFrame = -1;
		});
		const damaged = damagedGuide ? await rewriteScapeManifest(edited, (manifest: unknown) => {
			const { assets } = manifest as { assets: { sourceId: string; sha256: string }[] };
			const asset = assets.find(({ sourceId }) => sourceId === guide.id);
			assert.ok(asset);
			asset.sha256 = 'f'.repeat(64);
		}) : edited;
		const recovered = await archive.importScapeProject(damaged, store, { recover: true });
		const reopened: unknown = await store.loadProject(recovered.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(reopened.clips, [clip]);
		assert.deepEqual(reopened.sources, [source]);
		const stored = reopened.sources[0];
		assert.ok(stored?.kind === 'audio');
		assertPcmChannelsEqual(await readCustodyPcm(store, stored), [pcm], 'stored dialogue');
		const repairs = (recovered.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(({ path }) => path.endsWith('.type')).map(({ path, reasonCode }) => [path, reasonCode]);
		const inferredCaption = damage === 'missing-label-type' || damage === 'missing-label-and-audio-type'
			|| damage === 'missing-label-and-bad-guide' || damage.startsWith('missing-empty-label');
		const keepCaptions = damage === 'unrelated-metadata' || inferredCaption;
		const retainedTracks = project.tracks.filter(({ id }) => keepCaptions || id !== captions.id);
		assert.deepEqual(reopened.tracks, retainedTracks.map(track => track.id === guideTrack.id ? { ...track, clipIds: [] } : track));
		assert.deepEqual(repairs, inferredCaption ? [
			...(damage === 'missing-label-and-audio-type' ? [['tracks[0].type', 'data-reset']] : []),
			['tracks[1].type', 'data-reset'],
		] : []);
		await controller.actions.project.open(reopened);
		if (keepCaptions) assert.deepEqual(reopened.sequences, project.sequences);
		if (keepCaptions && !emptyCaptions) {
			const vtt = await controller.actions.labels.export({ format: 'vtt', download: false, trackIds: [captions.id] });
			assert.equal(vtt.text, 'WEBVTT\n\n1\n00:00:00.000 --> 00:00:00.250\nFirst &lt;cue&gt;\n\n'
				+ '2\n00:00:01.500 --> 00:00:03.000\nSecond &amp; last\n');
		}
		const mixed = await render(pcm.length);
		const expected = Math.fround(0.375 * Math.SQRT1_2);
		assert.deepEqual(mixed.map(channel => channel[1]), [expected, expected]);
		assert.deepEqual(await sender.loadProject(project.id), project);
	});
}

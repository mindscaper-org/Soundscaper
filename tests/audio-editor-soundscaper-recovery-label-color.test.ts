/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack, createLabelTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

for (const damage of ['unrelated-metadata', 'missing-sample-color', 'missing-musical-color', 'missing-sample-anchor-and-color',
	'missing-musical-anchor-and-color', 'explicit-null', 'invalid-range',
	'duplicate-label', 'competing-track-owner', 'changed-tempo'] as const) {
	void test(`A real Recover Copy preserves admitted label output after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); });
		const { archive, store, controller, render } = await audioRenderCustody(context);
		const pcm = createFixtureSamples(96, (index) => index % 8 === 0 ? -0 : (index % 8 - 3) / 8);
		const source = createAudioSource({ id: 'dialogue-source', sampleRate: 48_000, frameCount: pcm.length, channelCount: 1 });
		const writer = await sender.beginSourceWrite(source.storageKey, source);
		await writer.write([pcm]);
		await writer.commit();
		const clip = createAudioClip({ id: 'dialogue-clip', sourceId: source.id, durationFrames: pcm.length });
		const audio = createAudioTrack({ id: 'dialogue-track', clipIds: [clip.id] });
		const musical = damage === 'missing-musical-color' || damage === 'missing-musical-anchor-and-color' || damage === 'changed-tempo';
		const missingAnchor = damage === 'missing-sample-anchor-and-color' || damage === 'missing-musical-anchor-and-color';
		const labelTrack = createLabelTrack({ id: 'cue-track', name: 'Captions', labels: [
			{ id: 'prior', title: 'Prior', color: 'blue', startFrame: 0, endFrame: 24_000 },
			{ id: 'authored', title: 'Épisode <two> & dialogue', color: 'red', ...(musical
				? { anchor: 'musical', startBeat: { num: 3, den: 1 }, endBeat: { num: 5, den: 1 } }
				: { startFrame: 48_000, endFrame: 60_000 }) },
			{ id: 'later', title: 'Later', color: 'green', startFrame: 240_000, endFrame: 264_000 },
		] });
		const project = createSoundscaperProject({ id: 'missing-label-color', sampleRate: 48_000, sources: [source],
			primarySequenceId: 'programme', tracks: [labelTrack, audio], clips: [clip],
			sequences: [{ id: 'programme', trackIds: [labelTrack.id, audio.id] }, { id: 'alternate', trackIds: [] }],
			tempoMap: { mode: 'musical', events: [
				{ id: 'initial-tempo', beat: { num: 0, den: 1 }, bpm: { num: 120, den: 1 } },
				{ id: 'tempo-change', beat: { num: 4, den: 1 }, bpm: { num: 60, den: 1 } },
			] },
		});
		await sender.saveProject(project);
		const saved: unknown = await sender.loadProject(project.id);
		assert.ok(validateSoundscaperProject(saved));
		const exported = await archive.exportScapeProject(saved, sender);
		assert.ok(exported.blob);
		const input = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { tracks: { labels: Record<string, unknown>[] }[]; metadata: Record<string, unknown>;
				sequences: { trackIds: string[] }[]; tempoMap: { events: Record<string, unknown>[] } };
			const labels = raw.tracks[0]!.labels;
			const target = labels[1]!;
			if (damage === 'unrelated-metadata') raw.metadata.year = 2026;
			else if (damage === 'explicit-null') target.color = null;
			else delete target.color;
			if (missingAnchor) delete target.anchor;
			if (damage === 'invalid-range') target.endFrame = 12_000;
			if (damage === 'duplicate-label') labels.push({ ...target, title: 'Conflicting caption identity' });
			if (damage === 'competing-track-owner') raw.sequences[1]!.trackIds.push(labelTrack.id);
			if (damage === 'changed-tempo') raw.tempoMap.events[1]!.bpm = { num: 0, den: 1 };
		});
		const imported = await archive.importScapeProject(input, store, { recover: true });
		const reopened: unknown = await store.loadProject(imported.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, saved.id);
		const repaired = missingAnchor || damage === 'missing-sample-color' || damage === 'missing-musical-color';
		const keepsTarget = repaired || damage === 'unrelated-metadata';
		const savedTrack = saved.tracks.find(track => track.id === labelTrack.id);
		const reopenedTrack = reopened.tracks.find(track => track.id === labelTrack.id);
		assert.ok(savedTrack?.type === 'label' && reopenedTrack?.type === 'label');
		const expectedLabels = savedTrack.labels.filter(label => keepsTarget || label.id !== 'authored')
			.map(label => repaired && label.id === 'authored' ? { ...label, color: 'auto' } : label);
		assert.deepEqual(reopenedTrack.labels, expectedLabels);
		assert.deepEqual(reopened.clips, saved.clips);
		const stored = reopened.sources[0];
		assert.ok(stored?.kind === 'audio');
		assertPcmChannelsEqual(await readCustodyPcm(store, stored), [pcm], 'stored dialogue');
		const changes = imported.recoveryChanges as readonly ProjectRecoveryChange[] | undefined;
		assert.deepEqual(changes?.filter(({ path }) => path.endsWith('.color')).map(({ path, reasonCode }) => [path, reasonCode]),
			repaired ? [['tracks[0].labels[1].color', 'data-reset']] : []);
		assert.deepEqual(changes?.filter(({ path }) => path.endsWith('.anchor')).map(({ path, reasonCode }) => [path, reasonCode]),
			missingAnchor ? [['tracks[0].labels[1].anchor', 'data-reset']] : []);
		await controller.actions.project.open(reopened);
		const captions = await controller.actions.labels.export({ format: 'vtt', download: false, trackIds: [labelTrack.id] });
		const span = musical ? '00:00:01.500 --> 00:00:03.000' : '00:00:01.000 --> 00:00:01.250';
		assert.equal(captions.text, 'WEBVTT\n\n1\n00:00:00.000 --> 00:00:00.500\nPrior\n\n'
			+ (keepsTarget ? `2\n${span}\nÉpisode &lt;two&gt; &amp; dialogue\n\n` : '')
			+ `${keepsTarget ? '3' : '2'}\n00:00:05.000 --> 00:00:05.500\nLater\n`);
		assert.equal(captions.labelCount, keepsTarget ? 3 : 2);
		const output = await render(pcm.length);
		const centered = Math.fround(0.5 * Math.SQRT1_2);
		assert.deepEqual(output.map(channel => channel[7]), [centered, centered]);
		assert.deepEqual(await sender.loadProject(project.id), saved);
	});
}

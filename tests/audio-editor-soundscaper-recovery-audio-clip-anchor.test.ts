/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { resolveRuntimeClipProjection } from '../src/common/editor/runtime-clip-projection.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody, independentlyHashPcm } from './helpers/audio-render-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;
const DIALOGUE = createFixtureSamples(96, (frame) => frame === 0 ? -0 : 0.5);
const BED = createFixtureSamples(96, (frame) => frame === 0 ? -0 : 0.25);

for (const damage of ['unrelated-metadata', 'missing-sample-anchor', 'missing-musical-anchor', 'missing-beat-anchor',
	'changed-tempo', 'missing-sample-clock', 'mixed-domain', 'explicit-anchor', 'bad-source-digest',
	'competing-track-owner', 'competing-bin-owner', 'missing-audio-kind', 'missing-audio-kind-and-anchor',
	'missing-audio-kind-with-changed-tempo', 'missing-audio-kind-with-competing-owner', 'missing-audio-kind-with-bad-digest',
	'explicit-audio-kind'] as const) {
	void test(`A real Recover Copy keeps the audio placement after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); });
		const { archive, store, controller, render } = await audioRenderCustody(context);
		const dialogue = createAudioSource({ id: 'dialogue', frameCount: DIALOGUE.length, sampleRate: SAMPLE_RATE,
			channelCount: 1, contentSha256: independentlyHashPcm([DIALOGUE]) });
		const bed = createAudioSource({ id: 'bed', frameCount: BED.length, sampleRate: SAMPLE_RATE,
			channelCount: 1, contentSha256: independentlyHashPcm([BED]) });
		for (const [source, pcm] of [[dialogue, DIALOGUE], [bed, BED]] as const) {
			const writer = await sender.beginSourceWrite(source.storageKey, source);
			await writer.write([pcm]);
			await writer.commit();
		}
		const musical = damage === 'missing-musical-anchor' || damage === 'missing-beat-anchor' || damage === 'changed-tempo'
			|| damage === 'missing-audio-kind-and-anchor' || damage === 'missing-audio-kind-with-changed-tempo';
		const missingKind = damage.startsWith('missing-audio-kind');
		const missingAnchor = damage !== 'unrelated-metadata' && damage !== 'explicit-anchor' && damage !== 'explicit-audio-kind'
			&& (!missingKind || damage === 'missing-audio-kind-and-anchor');
		const clip = createAudioClip({ id: 'dialogue-clip', sourceId: dialogue.id, durationFrames: DIALOGUE.length,
			...(musical ? { anchor: 'musical', musicalStartBeat: { num: 3, den: 500 } } : { timelineStartFrame: 24 }),
			...(damage === 'missing-beat-anchor' ? { musicalExtent: 'beat', musicalDurationBeats: { num: 3, den: 500 } } : {}),
		});
		const bedClip = createAudioClip({ id: 'bed-clip', sourceId: bed.id, durationFrames: BED.length, timelineStartFrame: 256 });
		const project = createSoundscaperProject({ id: 'recover-missing-audio-clip-anchor', sampleRate: SAMPLE_RATE,
			sources: [dialogue, bed], clips: [clip, bedClip], tracks: [
				createAudioTrack({ id: 'dialogue-track', clipIds: [clip.id], gain: 0.75, locked: true }),
				createAudioTrack({ id: 'bed-track', clipIds: [bedClip.id] }),
			], tempoMap: { mode: 'musical', events: [{ id: 'origin', beat: { num: 0, den: 1 }, bpm: { num: 180, den: 1 } }] } });
		const authored = project.clips[0];
		assert.ok(authored?.kind === 'audio');
		const expectedStart = musical ? 96 : 24;
		assert.equal(resolveRuntimeClipProjection(project, authored).timelineStartFrame, expectedStart);
		assert.equal(resolveRuntimeClipProjection(project, authored).timelineEndFrame, expectedStart + DIALOGUE.length);
		const exported = await archive.exportScapeProject(project, sender);
		assert.ok(exported.blob);
		const input = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { clips: Record<string, unknown>[]; sources: Record<string, unknown>[]; sampleRate?: number;
				metadata: Record<string, unknown>; tempoMap: { events: Record<string, unknown>[] }; tracks: { clipIds: string[] }[];
				projectBin: { clips: Record<string, unknown>[] } };
			const saved = raw.clips[0]!;
			if (damage === 'unrelated-metadata') raw.metadata.year = 2026;
			if (damage === 'explicit-anchor') saved.anchor = 'future-anchor';
			if (damage === 'explicit-audio-kind') saved.kind = 'future-clip';
			if (missingAnchor) delete saved.anchor;
			if (missingKind) delete saved.kind;
			if (damage.endsWith('changed-tempo')) raw.tempoMap.events[0]!.bpm = { num: 180, den: 0 };
			if (damage === 'missing-sample-clock') delete raw.sampleRate;
			if (damage === 'mixed-domain') saved.musicalStartBeat = { num: 3, den: 500 };
			if (damage === 'bad-source-digest' || damage === 'missing-audio-kind-with-bad-digest') raw.sources[0]!.contentSha256 = 'f'.repeat(64);
			if (damage === 'competing-track-owner' || damage === 'missing-audio-kind-with-competing-owner') raw.tracks[1]!.clipIds.push(clip.id);
			if (damage === 'competing-bin-owner') raw.projectBin.clips.push({ ...authored, binItemId: 'distinct-bin-owner' });
		});
		const result = await archive.importScapeProject(input, store, { recover: true });
		const reopened: unknown = await store.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		const restored = damage === 'missing-sample-anchor' || damage === 'missing-musical-anchor' || damage === 'missing-beat-anchor';
		const restoresKind = damage === 'missing-audio-kind' || damage === 'missing-audio-kind-and-anchor';
		const keepsDialogue = restored || restoresKind || damage === 'unrelated-metadata';
		assert.deepEqual(reopened.clips, keepsDialogue ? project.clips : [bedClip]);
		assert.deepEqual(reopened.tracks[1], project.tracks[1]);
		assertPcmChannelsEqual(await readCustodyPcm(store, bed), [BED], 'the independent bed');
		if (keepsDialogue) {
			assert.deepEqual(reopened.tracks, project.tracks);
			assert.deepEqual(reopened.tempoMap, project.tempoMap);
			const recoveredClip = reopened.clips[0];
			assert.ok(recoveredClip);
			const projection = resolveRuntimeClipProjection(reopened, recoveredClip);
			assert.deepEqual([projection.timelineStartFrame, projection.timelineEndFrame], [expectedStart, expectedStart + DIALOGUE.length]);
			assertPcmChannelsEqual(await readCustodyPcm(store, dialogue), [DIALOGUE], 'the verified dialogue');
		}
		if (damage === 'competing-bin-owner') assert.equal(reopened.projectBin.clips[0]?.binItemId, 'distinct-bin-owner');
		const notes = (result.recoveryChanges as readonly ProjectRecoveryChange[] | undefined) ?? [];
		assert.deepEqual(notes.filter(({ path }) => path.endsWith('.anchor')).map(({ path, reasonCode }) => [path, reasonCode]),
			restored || (restoresKind && missingAnchor) ? [['clips[0].anchor', 'data-reset']] : []);
		assert.deepEqual(notes.filter(({ path }) => path === 'clips[0].kind').map(({ reasonCode }) => reasonCode),
			restoresKind ? ['data-reset'] : []);
		await controller.actions.project.open(reopened);
		const output = await render(352);
		for (const channel of output) {
			assert.ok(channel[288]! > 0.1, 'the independent bed remains audible');
			assert.equal(channel[expectedStart - 4], 0);
			if (keepsDialogue) assert.ok(channel[expectedStart + 24]! > 0.2, 'the original dialogue plays at its saved position');
			else assert.equal(channel[expectedStart + 24], 0, 'unverified or contradictory placement remains absent');
		}
	});
}

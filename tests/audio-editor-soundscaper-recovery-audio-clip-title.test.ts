/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody, independentlyHashPcm } from './helpers/audio-render-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;
const DIALOGUE = createFixtureSamples(96, (frame) => frame === 0 ? -0 : (frame + 1) / 128);
const BED = createFixtureSamples(96, (frame) => frame === 0 ? -0 : -0.25);

for (const damage of ['unrelated-metadata', 'missing-title', 'earlier-omitted-clip', 'explicit-invalid-title',
	'bad-source-digest', 'bad-source-extent', 'competing-track-owner', 'competing-bin-owner', 'competing-source-owner'] as const) {
	void test(`A real Recover Copy keeps only verified audio with an admissible clip title after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); });
		const { archive, store, controller, render } = await audioRenderCustody(context);
		const dialogue = createAudioSource({ id: 'dialogue', name: 'Dialogue – recorder A.wav', frameCount: DIALOGUE.length,
			sampleRate: SAMPLE_RATE, channelCount: 1, contentSha256: independentlyHashPcm([DIALOGUE]) });
		const bed = createAudioSource({ id: 'music', name: 'Bed.wav', frameCount: BED.length,
			sampleRate: SAMPLE_RATE, channelCount: 1, contentSha256: independentlyHashPcm([BED]) });
		for (const [source, pcm] of [[dialogue, DIALOGUE], [bed, BED]] as const) {
			const writer = await sender.beginSourceWrite(source.storageKey, source);
			await writer.write([pcm]);
			await writer.commit();
		}
		const binSources = damage === 'missing-title' ? createFixtureArray(64, (index) =>
			createAudioSource({ id: `independent-take-${index}`, name: `Bin Take ${index}`, sampleRate: SAMPLE_RATE,
				channelCount: 1, frameCount: BED.length })) : [];
		for (const source of binSources) {
			const writer = await sender.beginSourceWrite(source.storageKey, source);
			await writer.write([BED]);
			await writer.commit();
		}
		const binClips = binSources.map(source => createAudioClip({ id: `${source.id}-clip`, title: source.name,
			sourceId: source.id, durationFrames: source.frameCount }));
		const clip = createAudioClip({ id: 'dialogue-clip', title: 'Edited dialogue', sourceId: dialogue.id,
			timelineStartFrame: 40, durationFrames: 64, sourceStartFrame: 12, trimStartFrames: 12, trimEndFrames: 20 });
		const bedClip = createAudioClip({ id: 'music-clip', title: 'Edited music bed', sourceId: bed.id,
			timelineStartFrame: 160, durationFrames: BED.length });
		const project = createSoundscaperProject({ id: 'recover-missing-audio-clip-title', sampleRate: SAMPLE_RATE,
			sources: [dialogue, bed, ...binSources], clips: [clip, bedClip], projectBin: { clips: binClips }, tracks: [
				createAudioTrack({ id: 'dialogue-track', clipIds: [clip.id], gain: 0.75, locked: true }),
				createAudioTrack({ id: 'music-track', clipIds: [bedClip.id] }),
			], selection: { startFrame: 40, endFrame: 104, trackIds: ['dialogue-track'], clipIds: [clip.id] } });
		const authored = project.clips[0];
		assert.ok(authored?.kind === 'audio');
		const exported = await archive.exportScapeProject(project, sender);
		assert.ok(exported.blob);
		const damaged = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { clips: Record<string, unknown>[]; sources: Record<string, unknown>[];
				metadata: Record<string, unknown>; tracks: { clipIds: string[] }[]; projectBin: { clips: Record<string, unknown>[] } };
			const saved = raw.clips[0]!;
			if (damage === 'unrelated-metadata') raw.metadata.year = 2026;
			else if (damage === 'explicit-invalid-title') saved.title = null;
			else {
				delete saved.title;
				if (damage === 'earlier-omitted-clip') raw.clips.unshift({ ...saved, id: 'lost-clip', sourceId: 'lost-source' });
				if (damage === 'bad-source-digest') raw.sources[0]!.contentSha256 = 'f'.repeat(64);
				if (damage === 'bad-source-extent') saved.sourceStartFrame = 72;
				if (damage === 'competing-track-owner') raw.tracks[1]!.clipIds.push(clip.id);
				if (damage === 'competing-bin-owner') raw.projectBin.clips.push({ ...authored, binItemId: 'competing-bin-item' });
				if (damage === 'competing-source-owner') raw.sources.push({ ...raw.sources[0], name: 'Conflicting source owner.wav' });
			}
		});
		let unrelatedSourcesIndexed = 0;
		const set = Map.prototype.set;
		const observeSources = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, id: unknown, value: unknown) {
			if (typeof id === 'string' && id.startsWith('independent-take-') && !id.endsWith('-clip')) {
				const stack = new Error().stack;
				if (stack?.includes('at exactRecordIdIndex') && stack.includes('at createSavedTimelineClipEvidence')) unrelatedSourcesIndexed += 1;
			}
			return set.call(this, id, value);
		});
		let result: Awaited<ReturnType<typeof archive.importScapeProject>>;
		try { result = await archive.importScapeProject(damaged, store, { recover: true }); }
		finally { observeSources.mock.restore(); }
		const reopened: unknown = await store.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		const repairedSlot = damage === 'missing-title' ? 0 : damage === 'earlier-omitted-clip' ? 1 : null;
		const keepsDialogue = repairedSlot !== null || damage === 'unrelated-metadata';
		assert.deepEqual(reopened.clips, keepsDialogue
			? [repairedSlot === null ? authored : { ...authored, title: dialogue.name }, project.clips[1]] : project.clips.slice(1));
		assert.deepEqual(reopened.tracks[1], project.tracks[1]);
		assertPcmChannelsEqual(await readCustodyPcm(store, bed), [BED], 'independent music');
		if (keepsDialogue) {
			assert.deepEqual(reopened.tracks, project.tracks);
			assert.deepEqual(reopened.selection, project.selection);
			assertPcmChannelsEqual(await readCustodyPcm(store, dialogue), [DIALOGUE], 'original dialogue');
		}
		if (damage === 'competing-bin-owner') assert.equal(reopened.projectBin.clips[0]?.binItemId, 'competing-bin-item');
		const notes = (result.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(change => change.path.endsWith('.title')) ?? [];
		assert.deepEqual(notes.map(({ path, reasonCode }) => [path, reasonCode]), repairedSlot === null
			? [] : [[`clips[${String(repairedSlot)}].title`, 'data-reset']]);
		await controller.actions.project.open(reopened);
		const output = await render(256);
		for (const channel of output) {
			assert.ok(channel[184]! < -0.1, 'the independent music remains audible');
			assert.equal(channel[39], 0);
			assert.equal(channel[104], 0);
			if (keepsDialogue) assert.ok(channel[64]! > 0.1, 'trimmed dialogue plays at its saved position');
			else assert.equal(channel[64], 0, 'unverified or contradictory clips remain absent');
		}
		if (repairedSlot !== null) {
			await controller.actions.project.open(project);
			assertPcmChannelsEqual(output, await render(256), 'recovered render matches the originally authored mix');
		}
		if (binSources.length) {
			assert.deepEqual(reopened.sources, project.sources);
			assert.deepEqual(reopened.projectBin, project.projectBin);
			for (const source of binSources) assertPcmChannelsEqual(await readCustodyPcm(store, source), [BED], source.name);
			context.diagnostic(`${unrelatedSourcesIndexed} unrelated Bin source records indexed during timeline clip recovery`);
			assert.equal(unrelatedSourcesIndexed, 0);
		}
	});
}

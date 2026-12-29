/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { resolveRuntimeClipProjection } from '../src/common/editor/runtime-clip-projection.ts';
import { runtimeTimelineAnnotationContentRange } from '../src/common/editor/runtime-timeline-annotation-projection.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;
const GUIDE_START = 2_048;
const PCM = createFixtureSamples(64, (frame) => frame === 5 ? -0 : frame % 2 === 0 ? 0.5 : -0.25);
const GUIDE = createFixtureSamples(64, (frame) => frame === 5 ? -0 : frame % 2 === 0 ? -0.5 : 0.125);

for (const damage of ['unrelated-metadata', 'tempo-order', 'tempo-order-and-equivalent-rate', 'duplicate-beat',
	'duplicate-beat-and-equivalent-rate', 'duplicate-id', 'musical-order-with-missing-origin', 'displaced-origin', 'sample-locked-order',
	'sample-locked-order-and-equivalent-rate', 'sample-locked-order-with-conflicting-sample',
	'sample-locked-order-with-duplicate-sample', 'sample-locked-order-with-displaced-origin'] as const) {
	void test(`Scape Recover Copy restores only unambiguous tempo order after ${damage}`, async context => {
		const fixture = await audioRenderCustody(context);
		const { archive, controller, store } = fixture;
		const sender = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); });
		const music = createAudioSource({ id: 'music-pcm', sampleRate: SAMPLE_RATE, frameCount: PCM.length, channelCount: 1 });
		const guide = createAudioSource({ id: 'guide-pcm', sampleRate: SAMPLE_RATE, frameCount: GUIDE.length, channelCount: 1 });
		for (const [source, samples] of [[music, PCM], [guide, GUIDE]] as const) {
			const writer = await sender.beginSourceWrite(source.storageKey, source);
			await writer.write([samples]);
			await writer.commit();
		}
		const openingBeat = { num: 1, den: 50 };
		const laterBeat = { num: 1, den: 20 };
		const opening = createAudioClip({ id: 'opening-clip', sourceId: music.id, durationFrames: PCM.length,
			anchor: 'musical', musicalStartBeat: openingBeat });
		const later = createAudioClip({ id: 'later-clip', sourceId: music.id, durationFrames: PCM.length,
			anchor: 'musical', musicalStartBeat: laterBeat });
		const fixed = createAudioClip({ id: 'guide-clip', sourceId: guide.id, timelineStartFrame: GUIDE_START, durationFrames: GUIDE.length });
		const tracks = [createAudioTrack({ id: 'music', clipIds: [opening.id, later.id] }), createAudioTrack({ id: 'guide', clipIds: [fixed.id] })];
		const sampleLocked = damage.startsWith('sample-locked-order');
		const equivalentRate = damage.endsWith('and-equivalent-rate');
		const events = [
			{ id: 'origin', beat: { num: 0, den: 1 }, bpm: 120, samplePosition: 0 },
			{ id: 'first-change', beat: { num: 1, den: 100 }, bpm: 90, samplePosition: 240 },
			{ id: 'later-change', beat: { num: 1, den: 25 }, bpm: 150, samplePosition: 1_200 },
		];
		const project = createSoundscaperProject({ id: 'saved-tempo-order', sampleRate: SAMPLE_RATE, sources: [music, guide],
			clips: [opening, later, fixed], tracks, primarySequenceId: 'programme', sequences: [{ id: 'programme', trackIds: tracks.map(({ id }) => id) }],
			tempo: { detected: true }, tempoMap: { mode: sampleLocked ? 'sampleLocked' : 'musical',
				events: sampleLocked ? events : events.map(({ id, beat, bpm }) => ({ id, beat, bpm })) },
			signatureMap: { events: [{ id: 'meter-origin', bar: 0, numerator: 7, denominator: 8 }] },
			timelineAnnotations: [{ id: 'cue', sequenceId: 'programme', kind: 'marker', anchor: 'musical', positionBeat: openingBeat,
				name: 'Programme cue', color: 'blue', batchId: null, opaqueExtensions: {} }],
		});
		const starts = (value: typeof project) => value.clips.map(clip => resolveRuntimeClipProjection(value, clip).timelineStartFrame);
		assert.deepEqual(starts(project), [560, 1_392, GUIDE_START]);
		const exported = await archive.exportScapeProject(project, sender);
		assert.ok(exported.blob);
		const damaged = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { tempoMap: { events: Record<string, unknown>[] }; metadata: Record<string, unknown> };
			if (damage === 'unrelated-metadata') { raw.metadata.year = 2026; return; }
			const [origin, first, last] = raw.tempoMap.events;
			assert.ok(origin && first && last);
			if (damage === 'duplicate-id') first.id = last.id;
			if (equivalentRate) first.bpm = { num: 180, den: 2 };
			if (damage === 'sample-locked-order-with-conflicting-sample') first.samplePosition = 241;
			if (damage === 'sample-locked-order-with-duplicate-sample') first.samplePosition = last.samplePosition;
			raw.tempoMap.events = damage.endsWith('displaced-origin') ? [first, origin, last] : [origin, last, first];
			if (damage === 'musical-order-with-missing-origin') raw.tempoMap.events = [last, first];
			if (damage === 'duplicate-beat' || damage === 'duplicate-beat-and-equivalent-rate') {
				raw.tempoMap.events.push({ ...first, id: 'competing-change', bpm: last.bpm });
			}
		});
		const recovery = await controller.actions.project.openScapeFile(new File([damaged], 'Programme.sscape'), ({ kind }) => {
			assert.equal(kind, 'recovery');
			return 'copy';
		}, { recoverOnly: true });
		assert.ok(recovery && typeof recovery === 'object' && 'recoveryChanges' in recovery);
		const recoveryChanges = recovery.recoveryChanges;
		assert.ok(Array.isArray(recoveryChanges));
		const recovered = clipboardProject(controller.project);
		assert.notEqual(recovered.id, project.id);
		assert.deepEqual(clipboardProject(await store.loadProject(recovered.id)), recovered);
		assert.deepEqual(recovered.clips, project.clips);
		assert.deepEqual(recovered.signatureMap, project.signatureMap);
		const reordered = damage === 'tempo-order' || damage === 'tempo-order-and-equivalent-rate'
			|| damage === 'sample-locked-order' || damage === 'sample-locked-order-and-equivalent-rate'
			|| damage.endsWith('displaced-origin');
		const preserved = reordered || damage === 'unrelated-metadata';
		const expected = preserved ? [560, 1_392, GUIDE_START] : [480, 1_200, GUIDE_START];
		assert.deepEqual(starts(recovered), expected);
		assert.deepEqual(runtimeTimelineAnnotationContentRange(recovered), { startFrame: expected[0], endFrame: expected[0] });
		if (preserved) {
			assert.deepEqual(recovered.tempoMap, project.tempoMap);
			assert.deepEqual(recovered.tempo, project.tempo);
		}
		const reports = (recoveryChanges as readonly ProjectRecoveryChange[]).filter(({ path }) => path.startsWith('tempoMap.events'));
		const expectedReports = reordered ? [
			...(equivalentRate ? [['tempoMap.events[2].bpm', 'data-reset']] : []),
			['tempoMap.events', 'data-reset'],
		] : [];
		assert.deepEqual(reports.map(({ path, reasonCode }) => [path, reasonCode]), expectedReports);
		if (sampleLocked && reordered) assert.match(reports.at(-1)?.reason ?? '', /saved sample positions/);
		assertPcmChannelsEqual(await readCustodyPcm(store, music), [PCM], 'original signed-zero music');
		assertPcmChannelsEqual(await readCustodyPcm(store, guide), [GUIDE], 'original signed-zero fixed guide');
		const mixed = await fixture.render(GUIDE_START + GUIDE.length);
		for (const channel of mixed) {
			for (const frame of expected.slice(0, 2)) {
				assert.equal(channel[frame - 1], 0);
				assert.equal(channel[frame], Math.fround(PCM[0]! * Math.SQRT1_2));
			}
			assert.equal(channel[GUIDE_START], Math.fround(GUIDE[0]! * Math.SQRT1_2));
		}
	});
}

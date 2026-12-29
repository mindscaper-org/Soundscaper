/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { resolveRuntimeClipProjection } from '../src/common/editor/runtime-clip-projection.ts';
import { runtimeTimelineAnnotationContentRange } from '../src/common/editor/runtime-timeline-annotation-projection.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const PCM = createFixtureSamples(64, (index) => index === 5 ? -0 : index % 2 === 0 ? 0.5 : -0.25);

for (const damage of ['unrelated-metadata', 'musical-tempo', 'initial-tempo', 'sample-locked-tempo', 'zero-denominator',
	'duplicate-event', 'contradictory-sample-position', 'unexpected-fraction-field'] as const) {
	void test(`A real Recover Copy preserves exact playback after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); });
		const { archive, store, controller, render } = await audioRenderCustody(context);
		const audio = createAudioSource({ id: 'checked-audio', sampleRate: 48_000, frameCount: PCM.length, channelCount: 1 });
		const writer = await sender.beginSourceWrite(audio.storageKey, audio);
		await writer.write([PCM]);
		await writer.commit();
		const placement = { num: 1, den: 50 };
		const clip = createAudioClip({ id: 'checked-clip', sourceId: audio.id, durationFrames: PCM.length,
			anchor: 'musical', musicalStartBeat: placement });
		const track = createAudioTrack({ id: 'checked-track', clipIds: [clip.id] });
		const sampleLocked = damage === 'sample-locked-tempo' || damage === 'contradictory-sample-position';
		const events = [
			{ id: 'origin', beat: { num: 0, den: 1 }, bpm: 120, samplePosition: 0 },
			{ id: 'authored', beat: { num: 1, den: 100 }, bpm: 90, samplePosition: 240 },
			{ id: 'later', beat: { num: 1, den: 25 }, bpm: 150, samplePosition: 1_200 },
		];
		const project = createSoundscaperProject({ id: 'saved-rational-tempo', sampleRate: 48_000, sources: [audio], clips: [clip], tracks: [track],
			primarySequenceId: 'programme', sequences: [{ id: 'programme', trackIds: [track.id] }],
			tempoMap: { mode: sampleLocked ? 'sampleLocked' : 'musical',
				events: sampleLocked ? events : events.map(({ id, beat, bpm }) => ({ id, beat, bpm })) },
			signatureMap: { events: [{ id: 'meter-origin', bar: 0, numerator: 7, denominator: 8 }] },
			timelineAnnotations: [{ id: 'cue', sequenceId: 'programme', kind: 'marker', anchor: 'musical',
				positionBeat: placement, name: 'Dialogue cue', color: 'blue', batchId: null, opaqueExtensions: {} }],
		});
		assert.equal(resolveRuntimeClipProjection(project, clip).timelineStartFrame, 560);
		const exported = await archive.exportScapeProject(project, sender);
		assert.ok(exported.blob);
		const slot = damage === 'initial-tempo' ? 0 : 1;
		const edited = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { tempoMap: { events: Record<string, unknown>[] }; metadata: Record<string, unknown> };
			if (damage === 'unrelated-metadata') { raw.metadata.year = 2026; return; }
			const event = raw.tempoMap.events[slot]!;
			event.bpm = { num: slot === 0 ? 240 : 180, den: damage === 'zero-denominator' ? 0 : 2,
				...(damage === 'unexpected-fraction-field' ? { override: true } : {}) };
			if (damage === 'duplicate-event') event.id = 'origin';
			if (damage === 'contradictory-sample-position') event.samplePosition = 241;
		});
		const recovered = await archive.importScapeProject(edited, store, { recover: true });
		const reopened: unknown = await store.loadProject(recovered.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(reopened.clips, project.clips);
		assert.deepEqual(reopened.sources, project.sources);
		assert.deepEqual(reopened.signatureMap, project.signatureMap);
		assertPcmChannelsEqual(await readCustodyPcm(store, audio), [PCM], 'verified stored PCM');
		const repaired = damage === 'musical-tempo' || damage === 'sample-locked-tempo' || damage === 'initial-tempo';
		const expectedStart = repaired || damage === 'unrelated-metadata' ? 560 : 480;
		assert.equal(resolveRuntimeClipProjection(reopened, reopened.clips[0]!).timelineStartFrame, expectedStart);
		assert.deepEqual(runtimeTimelineAnnotationContentRange(reopened), { startFrame: expectedStart, endFrame: expectedStart });
		const notes = (recovered.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)?.filter(change =>
			change.path.endsWith('.bpm') && change.reason.includes('equivalent')) ?? [];
		assert.deepEqual(notes.map(({ path, reasonCode }) => [path, reasonCode]), repaired
			? [[`tempoMap.events[${String(slot)}].bpm`, 'data-reset']] : []);
		if (expectedStart === 560) assert.deepEqual(reopened.tempoMap, project.tempoMap);
		await controller.actions.project.open(reopened);
		const output = await render(700);
		for (const channel of output) {
			assert.equal(channel[expectedStart - 1], 0);
			assert.equal(channel[expectedStart], Math.fround(0.5 * Math.SQRT1_2));
			assert.equal(channel[expectedStart + PCM.length], 0);
		}
	});
}

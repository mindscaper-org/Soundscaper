/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { resolveRuntimeClipProjection } from '../src/common/editor/runtime-clip-projection.ts';
import { runtimeTimelineAnnotationContentRange } from '../src/common/editor/runtime-timeline-annotation-projection.ts';
import { beatToSampleFrame } from '../src/common/editor/timeline-time.ts';
import { createSoundscaperProjectRecoveryActions } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';

for (const damage of [
	'unrelated-metadata', 'tempo-event', 'first-event', 'duplicate-beat', 'duplicate-id', 'sample-locked-event',
] as const) {
	void test(`Recover Copy reopens intact musical positions after ${damage}`, async context => {
		const store = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await store.close(); });
		const pcm = Float32Array.of(0.125, -0.5, 0.75, -0);
		const source = createAudioSource({ id: 'song', frameCount: pcm.length, sampleRate: 48_000, channelCount: 1 });
		const writer = await store.beginSourceWrite(source.storageKey, source);
		await writer.write([pcm]);
		await writer.commit();
		const clip = createAudioClip({ id: 'tempo-clip', sourceId: source.id, durationFrames: pcm.length,
			anchor: 'musical', musicalStartBeat: { num: 6, den: 1 } });
		const track = createAudioTrack({ id: 'tempo-track', clipIds: [clip.id] });
		const base = createSoundscaperProject({ id: 'recover-tempo-event', sources: [source], clips: [clip], tracks: [track] });
		const sampleLocked = damage === 'sample-locked-event';
		const events = [{ id: 'origin', beat: 0, bpm: 90 }, { id: 'verse', beat: 4, bpm: 120 },
			{ id: 'breakdown', beat: 8, bpm: 150 }, { id: 'outro', beat: 12, bpm: 180 }];
		const frames = [0, 128_000, 224_000, 300_800];
		const project = createSoundscaperProject({ ...base, tempo: { ...base.tempo, detected: true },
			tempoMap: { mode: sampleLocked ? 'sampleLocked' : 'musical',
				events: sampleLocked ? events.map((event, index) => ({ ...event, samplePosition: frames[index] })) : events },
			signatureMap: { events: [{ id: 'meter-origin', bar: 0, numerator: 7, denominator: 8 },
				{ id: 'meter-later', bar: 6, numerator: 5, denominator: 4 }] },
			timelineAnnotations: [{ id: 'song-cue', sequenceId: base.primarySequenceId, kind: 'marker', anchor: 'musical',
				positionBeat: { num: 6, den: 1 }, name: 'Verse cue', color: 'blue', batchId: null, opaqueExtensions: {} }],
		});
		const startOfClip = (value: typeof project) => resolveRuntimeClipProjection(value, value.clips[0]!).timelineStartFrame;
		assert.equal(startOfClip(project), 176_000);
		assert.deepEqual(runtimeTimelineAnnotationContentRange(project), { startFrame: 176_000, endFrame: 176_000 });
		assert.equal(beatToSampleFrame(16, project.tempoMap, 48_000), 364_800);
		const badSlot = damage === 'first-event' ? 0 : 2;
		const damagedEvents = project.tempoMap.events.map((event, index) => index === badSlot ? {
			...event, bpm: { ...event.bpm, den: 0 },
			...(damage === 'duplicate-id' ? { id: 'verse' } : {}),
			...(damage === 'duplicate-beat' ? { beat: { num: 4, den: 1 } } : {}),
		} : event);
		const damaged = damage === 'unrelated-metadata' ? { ...project, metadata: { damaged: true } }
			: { ...project, tempoMap: { ...project.tempoMap, events: damagedEvents } };
		await store.saveProject(project);
		assert.throws(() => validateSoundscaperProject(damaged));
		store.memory.projects.set(project.id, damaged);
		const recovery = createSoundscaperProjectRecoveryActions(store);
		const inspection = await recovery.inspect(project.id);
		assert.equal(inspection.candidates[0]?.status, 'repairable');
		const result = await recovery.recover(inspection, 0);
		const reopened: unknown = await store.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(store.memory.projects.get(project.id), damaged);
		assert.deepEqual(reopened.sources, [source]);
		assert.deepEqual(reopened.clips, [clip]);
		assert.deepEqual(reopened.signatureMap, project.signatureMap);
		const samples: number[] = [];
		for await (const chunk of store.readSourceChunks(source.storageKey)) samples.push(...chunk.channels[0]!);
		assert.deepEqual(samples, [...pcm]);
		const notes = result.changes.filter(({ path }) => path.startsWith('tempoMap'));
		if (damage !== 'unrelated-metadata' && damage !== 'tempo-event') {
			assert.deepEqual(reopened.tempoMap, base.tempoMap);
			assert.equal(startOfClip(reopened), 144_000);
			assert.deepEqual(notes.map(({ path }) => path), ['tempoMap']);
			return;
		}
		assert.equal(startOfClip(reopened), 176_000);
		assert.deepEqual(runtimeTimelineAnnotationContentRange(reopened), { startFrame: 176_000, endFrame: 176_000 });
		assert.deepEqual(reopened.tempo, project.tempo);
		const expected = damage === 'unrelated-metadata' ? project.tempoMap.events : project.tempoMap.events.filter((_, index) => index !== badSlot);
		assert.deepEqual(reopened.tempoMap, { ...project.tempoMap, events: expected });
		assert.equal(beatToSampleFrame(16, reopened.tempoMap, 48_000), damage === 'unrelated-metadata' ? 364_800 : 384_000);
		assert.deepEqual(notes.map(({ path, reasonCode }) => [path, reasonCode]), damage === 'tempo-event'
			? [['tempoMap.events[2].bpm', 'data-reset'], ['tempoMap', 'references-reset']] : []);
	});
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveMasteringSequenceExport } from '../src/common/editor/mastering-sequence-export.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { resolveRuntimeTimelineAnnotationsProjection } from '../src/common/editor/runtime-timeline-annotation-projection.ts';
import { nextTimelineAnnotation } from '../src/common/editor/timeline-annotation-navigation.ts';
import { readSoundscaperRecoveryAvailableMediaSources } from '../src/soundscaper/editor-project-recovery-media.ts';
import { createSoundscaperProjectRecoveryActions } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

for (const damage of ['unrelated-metadata', 'region-color', 'region-timing', 'duplicate-id', 'competing-batch-owner', 'missing-owner'] as const) {
	void test(`Recover Copy reopens a deliverable mastering sequence after ${damage}`, async context => {
		const store = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await store.close(); });
		const pcm = createFixtureSamples(400, (index) => (index % 16 - 8) / 16);
		const source = createAudioSource({ id: 'album-mix', frameCount: pcm.length, sampleRate: 48_000, channelCount: 1 });
		const clip = createAudioClip({ id: 'album-clip', sourceId: source.id, durationFrames: pcm.length });
		const track = createAudioTrack({ id: 'album-track', clipIds: [clip.id] });
		const writer = await store.beginSourceWrite(source.storageKey, source);
		await writer.write([pcm]);
		await writer.commit();
		const base = createSoundscaperProject({ id: 'recover-region-color', sources: [source], clips: [clip], tracks: [track] });
		const sequenceId = base.primarySequenceId;
		const timelineAnnotations = ['part-a', 'part-b'].map((id, index) => ({
			id, kind: 'region', anchor: 'sample', sequenceId, name: `Production region ${String(index + 1)}`,
			color: index === 0 ? 'blue' : 'green', startFrame: index * 100, endFrame: (index + 1) * 100,
			batchId: index === 0 ? 'original-album-regions' : null,
			opaqueExtensions: { 'org.soundscaper.test': { note: 'Retain the source range' } },
		}));
		const alternateSequence = { id: 'alternate', rate: { num: 25, den: 1 }, trackIds: [] };
		const project = createSoundscaperProject({ ...base, timelineAnnotations, sequences: [...base.sequences, alternateSequence],
			selection: { ...base.selection, annotationIds: ['part-a'] }, masteringSequences: [{
				id: 'mastered-album', sequenceId, name: 'Final album order', entries: [
					{ id: 'entry-b', annotationId: 'part-b', title: 'Overture', gapBeforeFrames: 7 },
					{ id: 'entry-a', annotationId: 'part-a', title: 'First theme', gapBeforeFrames: 19 },
				],
			}, { id: 'alternate-order', sequenceId, name: 'Alternate order', entries: [{ id: 'alternate-b', annotationId: 'part-b' }] }],
		});
		const request = { masteringSequenceId: 'mastered-album', mode: 'mix', outputSampleRate: 48_000, admMetadata: null };
		const alternate = { ...request, masteringSequenceId: 'alternate-order' };
		const originalPlan = resolveMasteringSequenceExport(project, request);
		assert.ok(originalPlan);
		assert.deepEqual(originalPlan.cues.map(({ sampleOffset }) => sampleOffset), [7, 126]);
		const region = project.timelineAnnotations[0]!;
		const sibling = project.timelineAnnotations[1]!;
		const broken = { ...region, color: 'rgb(9,8,7)', ...(damage === 'region-timing' ? { endFrame: -1 } : {}),
			...(damage === 'missing-owner' ? { sequenceId: 'missing' } : {}) };
		const duplicate = { ...region, color: 'orange', name: 'Another production region', startFrame: 10 };
		const otherOwner = { ...region, id: 'other-sequence-region', sequenceId: alternateSequence.id };
		const damaged = damage === 'unrelated-metadata' ? { ...project, metadata: { damaged: true } }
			: { ...project, timelineAnnotations: [broken, sibling, ...(damage === 'duplicate-id' ? [duplicate] : []),
				...(damage === 'competing-batch-owner' ? [otherOwner] : [])] };
		await store.saveProject(project);
		assert.throws(() => validateSoundscaperProject(damaged));
		store.memory.projects.set(project.id, damaged);
		assert.deepEqual(await readSoundscaperRecoveryAvailableMediaSources(store, damaged), new Set([source.id]));
		const recovery = createSoundscaperProjectRecoveryActions(store);
		const review = await recovery.inspect(project.id);
		assert.equal(review.candidates[0]?.status, 'repairable');
		const result = await recovery.recover(review, 0);
		const reopened: unknown = await store.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(store.memory.projects.get(project.id), damaged);
		assert.deepEqual(reopened.sources, [source]);
		assert.deepEqual(reopened.clips, [clip]);
		assert.deepEqual(reopened.masteringSequences, project.masteringSequences);
		const storedSamples: number[] = [];
		for await (const chunk of store.readSourceChunks(source.storageKey)) storedSamples.push(...chunk.channels[0]!);
		assert.deepEqual(storedSamples, [...pcm]);
		assert.deepEqual(resolveMasteringSequenceExport(reopened, alternate), resolveMasteringSequenceExport(project, alternate));
		const next = nextTimelineAnnotation(resolveRuntimeTimelineAnnotationsProjection(reopened), { sequenceId, playheadFrame: 0 });
		const reports = result.changes.filter(({ path }) => path.startsWith('timelineAnnotations'));
		if (damage === 'region-timing' || damage === 'missing-owner' || damage === 'competing-batch-owner') {
			assert.deepEqual(reopened.timelineAnnotations, damage === 'competing-batch-owner' ? [sibling, otherOwner] : [sibling]);
			assert.deepEqual(reopened.selection.annotationIds, []);
			assert.equal(next?.id, 'part-b');
			assert.throws(() => resolveMasteringSequenceExport(reopened, request), /part-a|region/iu);
			assert.deepEqual(reports.map(({ path }) => path), ['timelineAnnotations[0]']);
			return;
		}
		if (damage === 'duplicate-id') {
			assert.deepEqual(reopened.timelineAnnotations, [sibling, duplicate]);
			assert.equal(next?.timelineStartFrame, 10);
			assert.deepEqual(reports.map(({ path }) => path), ['timelineAnnotations[0]']);
			return;
		}
		assert.deepEqual(resolveMasteringSequenceExport(reopened, request), originalPlan);
		assert.deepEqual(reopened.timelineAnnotations, damage === 'region-color' ? [{ ...region, color: 'auto' }, sibling] : project.timelineAnnotations);
		assert.deepEqual(reopened.selection.annotationIds, ['part-a']);
		assert.equal(next?.id, 'part-a');
		assert.deepEqual(reports.map(({ path, reasonCode }) => [path, reasonCode]), damage === 'region-color'
			? [['timelineAnnotations[0].color', 'data-reset']] : []);
	});
}

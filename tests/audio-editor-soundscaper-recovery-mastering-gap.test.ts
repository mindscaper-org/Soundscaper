/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveMasteringSequenceExport } from '../src/common/editor/mastering-sequence-export.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProjectRecoveryActions } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

for (const damage of ['unrelated-metadata', 'negative-gap', 'duplicate-entry', 'duplicate-sequence', 'missing-owner'] as const) {
	void test(`Recover Copy reopens the authored mastering order after ${damage}`, async context => {
		const store = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await store.close(); });
		const source = createAudioSource({ id: 'album-mix', frameCount: 400, sampleRate: 48_000, channelCount: 1 });
		const clip = createAudioClip({ id: 'album-clip', sourceId: source.id, durationFrames: 400 });
		const track = createAudioTrack({ id: 'album-track', clipIds: [clip.id] });
		const pcm = createFixtureSamples(400, (index) => (index % 16 - 8) / 16);
		const writer = await store.beginSourceWrite(source.storageKey, source);
		await writer.write([pcm]);
		await writer.commit();
		const base = createSoundscaperProject({ id: 'recover-mastering-entry', sources: [source], clips: [clip], tracks: [track] });
		const sequenceId = base.primarySequenceId;
		const timelineAnnotations = ['part-a', 'part-b', 'part-c'].map((id, index) => ({
			id, kind: 'region', anchor: 'sample', sequenceId, name: `Production region ${String(index + 1)}`, color: 'blue',
			startFrame: index * 100, endFrame: (index + 1) * 100, batchId: null, opaqueExtensions: {},
		}));
		const project = createSoundscaperProject({ ...base, timelineAnnotations, masteringSequences: [{
			id: 'mastered-album', sequenceId, name: 'Final album order', entries: [
				{ id: 'entry-c', annotationId: 'part-c', title: 'Overture', gapBeforeFrames: 7, fadeInFrames: 2, fadeOutFrames: 4, metadata: { media: 'C' } },
				{ id: 'entry-a', annotationId: 'part-a', title: 'First theme', gapBeforeFrames: 19, fadeInFrames: 3, fadeOutFrames: 5, metadata: { media: 'A' } },
				{ id: 'entry-b', annotationId: 'part-b', gapBeforeFrames: 13, fadeInFrames: 8, fadeOutFrames: 9, metadata: { media: 'B' } },
			], opaqueExtensions: { 'org.soundscaper.test': { note: 'Master ready' } },
		}, { id: 'alternate-order', sequenceId, name: 'Alternate order', entries: [{ id: 'alternate-a', annotationId: 'part-a' }] }] });
		const [album, alternate] = project.masteringSequences;
		assert.ok(album && alternate);
		const request = { masteringSequenceId: album.id, mode: 'mix', outputSampleRate: 48_000, admMetadata: null };
		const plan = resolveMasteringSequenceExport(project, request);
		assert.ok(plan);
		assert.deepEqual(plan.plan.segments.map(({ entryId }) => entryId), ['entry-c', 'entry-a', 'entry-b']);
		assert.deepEqual(plan.cues.map(({ sampleOffset }) => sampleOffset), [7, 126, 239]);
		const entries = album.entries.map((entry, index) => index === 1 ? { ...entry, gapBeforeFrames: -37,
			id: damage === 'duplicate-entry' ? 'entry-c' : entry.id } : entry);
		const broken = { ...album, sequenceId: damage === 'missing-owner' ? 'missing-timeline' : album.sequenceId, entries };
		const competing = { ...alternate, id: album.id, name: 'Other order' };
		const damaged = damage === 'unrelated-metadata' ? { ...project, metadata: { damaged: true } }
			: { ...project, masteringSequences: [broken, alternate, ...(damage === 'duplicate-sequence' ? [competing] : [])] };
		await store.saveProject(project);
		assert.throws(() => validateSoundscaperProject(damaged));
		store.memory.projects.set(project.id, damaged);
		const recovery = createSoundscaperProjectRecoveryActions(store);
		const review = await recovery.inspect(project.id);
		assert.equal(review.candidates[0]?.status, 'repairable');
		const result = await recovery.recover(review, 0);
		const reopened: unknown = await store.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(store.memory.projects.get(project.id), damaged);
		assert.deepEqual(reopened.timelineAnnotations, project.timelineAnnotations);
		assert.deepEqual(reopened.sources, [source]);
		assert.deepEqual(reopened.clips, [clip]);
		const storedSamples: number[] = [];
		for await (const chunk of store.readSourceChunks(source.storageKey)) storedSamples.push(...chunk.channels[0]!);
		assert.deepEqual(storedSamples, [...pcm]);
		const alternateRequest = { ...request, masteringSequenceId: alternate.id };
		assert.deepEqual(resolveMasteringSequenceExport(reopened, alternateRequest), resolveMasteringSequenceExport(project, alternateRequest));
		const reports = result.changes.filter(({ path }) => path.startsWith('masteringSequences'));
		if (damage === 'duplicate-entry' || damage === 'duplicate-sequence' || damage === 'missing-owner') {
			assert.deepEqual(reopened.masteringSequences, damage === 'duplicate-sequence' ? [alternate, competing] : [alternate]);
			assert.deepEqual(reports.map(({ path }) => path), ['masteringSequences[0]']);
			return;
		}
		const reopenedPlan = resolveMasteringSequenceExport(reopened, request);
		assert.ok(reopenedPlan);
		if (damage === 'unrelated-metadata') {
			assert.deepEqual(reopened.masteringSequences, project.masteringSequences);
			assert.deepEqual(reopenedPlan, plan);
			assert.deepEqual(reports, []);
			return;
		}
		assert.deepEqual(reopened.masteringSequences, [{ ...album, entries: album.entries.map((entry, index) =>
			index === 1 ? { ...entry, gapBeforeFrames: 0 } : entry) }, alternate]);
		assert.deepEqual(reopenedPlan.plan.segments.map(({ entryId }) => entryId), ['entry-c', 'entry-a', 'entry-b']);
		assert.deepEqual(reopenedPlan.cues.map(({ sampleOffset }) => sampleOffset), [7, 107, 220]);
		assert.deepEqual(reports.map(({ path, reasonCode }) => [path, reasonCode]), [['masteringSequences[0].entries[1].gapBeforeFrames', 'data-reset']]);
	});
}

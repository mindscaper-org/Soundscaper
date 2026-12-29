/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { resolveRuntimeTimelineAnnotationsProjection } from '../src/common/editor/runtime-timeline-annotation-projection.ts';
import { nextTimelineAnnotation } from '../src/common/editor/timeline-annotation-navigation.ts';
import { normalizeRational } from '../src/common/editor/timeline-time.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody, independentlyHashPcm } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { readRiffChunks } from './helpers/read-riff-chunks.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const sampleRate = 48_000;
const damages = ['region-kind-missing', 'marker-kind-missing', 'explicit-invalid-kind',
	'competing-coordinates', 'wrong-domain-coordinates', 'invalid-span', 'duplicate-id'] as const;

for (const { anchor, damage } of (['sample', 'musical'] as const).flatMap(anchor => damages.map(damage => ({ anchor, damage })))) {
	void test(`A real Recover Copy restores exact ${anchor} annotation kinds after ${damage}`, async context => {
		const { archive, controller, open, store } = await audioRenderCustody(context);
		const donor = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await donor.close(); });
		const pcm = createFixtureSamples(128, (frame) => frame === 7 ? -0 : (frame % 17 - 8) / 16);
		const source = createAudioSource({ id: 'performance-body', frameCount: pcm.length, sampleRate, channelCount: 1,
			contentSha256: independentlyHashPcm([pcm]) });
		const clip = createAudioClip({ id: 'performance', sourceId: source.id, durationFrames: pcm.length });
		const track = createAudioTrack({ id: 'programme', clipIds: [clip.id] });
		const sequenceId = 'running-order';
		const beat = (frame: number) => normalizeRational({ num: frame, den: sampleRate / 2 });
		const span = (startFrame: number, endFrame: number) => anchor === 'sample' ? { startFrame, endFrame }
			: { startBeat: beat(startFrame), endBeat: beat(endFrame) };
		const region = { id: 'opening-act', name: 'Opening', ...span(16, 48), kind: 'region', sequenceId,
			anchor, color: 'green', batchId: 'original-acts', opaqueExtensions: { edition: 'Original' } };
		const closing = { ...region, id: 'closing-act', name: 'Closing', ...span(72, 104) };
		const marker = { id: 'entry-marker', name: 'Entry', kind: 'marker', sequenceId, anchor,
			...(anchor === 'sample' ? { positionFrame: 7 } : { positionBeat: beat(7) }),
			color: 'orange', batchId: null, opaqueExtensions: {} };
		const project = createSoundscaperProject({ id: 'saved-annotation-kind', sampleRate, masterChannels: 1,
			sources: [source], clips: [clip], tracks: [track], primarySequenceId: sequenceId, sequences: [{ id: sequenceId, trackIds: [track.id] }],
			...(anchor === 'musical' ? { tempoMap: { mode: 'musical', events: [{ id: 'opening-tempo', beat: beat(0), bpm: 120 }] } } : {}),
			timelineAnnotations: [region, closing, marker], selection: { annotationIds: [region.id] },
			masteringSequences: [{ id: 'ordered-master', sequenceId, name: 'Authored order', entries: [
				{ id: 'finale', annotationId: closing.id, gapBeforeFrames: 5 }, { id: 'opening', annotationId: region.id, gapBeforeFrames: 13 },
			] }, { id: 'alternate', sequenceId, name: 'Alternate', entries: [{ id: 'closing-only', annotationId: closing.id }] }],
		});
		const writer = await donor.beginSourceWrite(source.storageKey, source);
		await writer.write([pcm]);
		await writer.commit();
		const saved = await archive.exportScapeProject(project, donor);
		assert.ok(saved.blob);
		await open(project, new Map([[source.id, [pcm]]]));
		const restoredKind = damage === 'region-kind-missing' || damage === 'marker-kind-missing';
		const orderId = restoredKind ? 'ordered-master' : 'alternate';
		const exportWave = async (): Promise<ReadonlyMap<string, Uint8Array>> => {
			const result: unknown = await controller.actions.export.start({ format: 'wav', mode: 'mix', sampleRate,
				masteringSequenceId: orderId, sampleFormat: 'float32', channelMapping: 'preserve', dither: 'none', includeTail: false });
			assert.ok(result && typeof result === 'object' && 'url' in result && typeof result.url === 'string');
			try {
				const response = await fetch(result.url);
				assert.equal(response.ok, true);
				return readRiffChunks(new Uint8Array(await response.arrayBuffer()));
			} finally { URL.revokeObjectURL(result.url); }
		};
		const expected = await exportWave();
		const candidate = damage === 'marker-kind-missing' ? 2 : 0;
		const damaged = await rewriteScapeProjectDocument(saved.blob, (document: unknown) => {
			const raw = document as { timelineAnnotations: Record<string, unknown>[] };
			const annotation = raw.timelineAnnotations[candidate]!;
			if (damage === 'explicit-invalid-kind') annotation.kind = 'future-annotation';
			else delete annotation.kind;
			if (damage === 'competing-coordinates') Object.assign(annotation, anchor === 'sample' ? { positionFrame: 20 } : { positionBeat: beat(20) });
			if (damage === 'wrong-domain-coordinates') Object.assign(annotation, anchor === 'sample' ? { positionBeat: beat(20) } : { positionFrame: 20 });
			if (damage === 'invalid-span') Object.assign(annotation, span(16, 10));
			if (damage === 'duplicate-id') raw.timelineAnnotations.push({ ...region, name: 'Competing opening', ...span(8, 48) });
		});
		const recovery: unknown = await controller.actions.project.openScapeFile(new File([damaged], 'Programme.sscape'), ({ kind }) => {
			assert.equal(kind, 'recovery');
			return 'copy';
		}, { recoverOnly: true });
		assert.ok(recovery && typeof recovery === 'object' && 'recoveryChanges' in recovery);
		const changes = recovery.recoveryChanges;
		assert.ok(Array.isArray(changes));
		const active = clipboardProject(controller.project);
		const reopened: unknown = await store.loadProject(active.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		const recoveredSource = reopened.sources.find(({ id }) => id === reopened.clips[0]?.sourceId);
		assert.ok(recoveredSource?.kind === 'audio');
		assert.equal(recoveredSource.contentSha256, source.contentSha256);
		assert.deepEqual(await readCustodyPcm(store, recoveredSource), [pcm]);
		assert.deepEqual(reopened.timelineAnnotations.find(({ id }) => id === closing.id), project.timelineAnnotations[1]);
		assert.deepEqual(reopened.timelineAnnotations.find(({ name }) => name === (candidate === 2 ? marker.name : region.name)),
			restoredKind ? project.timelineAnnotations[candidate] : undefined);
		if (restoredKind) {
			assert.deepEqual(reopened.timelineAnnotations, project.timelineAnnotations);
			assert.deepEqual(reopened.selection.annotationIds, [region.id]);
			assert.deepEqual(reopened.masteringSequences, project.masteringSequences);
		}
		const next = nextTimelineAnnotation(resolveRuntimeTimelineAnnotationsProjection(reopened), { sequenceId, playheadFrame: 0 });
		assert.equal(next?.id, marker.id);
		const reports = (changes as readonly ProjectRecoveryChange[]).filter(({ path }) => path.startsWith('timelineAnnotations'));
		assert.deepEqual(reports.map(({ path }) => path), [restoredKind ? `timelineAnnotations[${String(candidate)}].kind` : 'timelineAnnotations[0]']);
		const actual = await exportWave();
		assert.ok(actual.get('cue '));
		assert.ok(actual.get('data'));
		assert.deepEqual(actual.get('cue '), expected.get('cue '));
		assert.deepEqual(actual.get('data'), expected.get('data'));
	});
}

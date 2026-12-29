/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody, independentlyHashPcm } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { readRiffChunks } from './helpers/read-riff-chunks.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;

for (const damage of ['absent', 'explicit-invalid', 'invalid-time', 'competing-id'] as const) {
	void test(`Recover Copy preserves authored region delivery only from an unambiguous absent extension bag after ${damage}`, async context => {
		const { archive, controller, open, store } = await audioRenderCustody(context);
		const pcm = createFixtureSamples(128, (index) => index === 7 ? -0 : (index % 17 - 8) / 16);
		const source = createAudioSource({ id: 'performance-body', frameCount: pcm.length, sampleRate: SAMPLE_RATE,
			channelCount: 1, contentSha256: independentlyHashPcm([pcm]) });
		const clip = createAudioClip({ id: 'performance', sourceId: source.id, durationFrames: pcm.length });
		const track = createAudioTrack({ id: 'programme', clipIds: [clip.id] });
		const sequenceId = 'running-order';
		const regions = [
			{ id: 'opening-act', name: 'Opening', startFrame: 16, endFrame: 48, opaqueExtensions: {} },
			{ id: 'closing-act', name: 'Closing', startFrame: 72, endFrame: 104, opaqueExtensions: { edition: 'Original' } },
		].map(region => ({ ...region, kind: 'region', sequenceId, anchor: 'sample', color: 'green', batchId: 'original-acts' }));
		const project = createSoundscaperProject({ id: 'saved-region-cue', sampleRate: SAMPLE_RATE, masterChannels: 1,
			sources: [source], clips: [clip], tracks: [track], primarySequenceId: sequenceId, sequences: [{ id: sequenceId, trackIds: [track.id] }],
			timelineAnnotations: regions,
			masteringSequences: [{
				id: 'programme-master', sequenceId, name: 'Authored order', entries: [
					{ id: 'finale', annotationId: 'closing-act', gapBeforeFrames: 5 },
					{ id: 'opening', annotationId: 'opening-act', gapBeforeFrames: 13 },
				],
			}, { id: 'alternate', sequenceId, name: 'Alternate', entries: [{ id: 'room-tone', annotationId: 'closing-act' }] }],
		});
		await open(project, new Map([[source.id, [pcm]]]));
		const exportWave = async (masteringSequenceId: string): Promise<ReadonlyMap<string, Uint8Array>> => {
			const result: unknown = await controller.actions.export.start({ format: 'wav', mode: 'mix', sampleRate: SAMPLE_RATE,
				masteringSequenceId, sampleFormat: 'float32', channelMapping: 'preserve', dither: 'none', includeTail: false });
			assert.ok(result && typeof result === 'object' && 'url' in result && typeof result.url === 'string');
			try {
				const response = await fetch(result.url);
				assert.equal(response.ok, true);
				return readRiffChunks(new Uint8Array(await response.arrayBuffer()));
			} finally { URL.revokeObjectURL(result.url); }
		};
		const preserved = damage === 'absent';
		const orderId = preserved ? 'programme-master' : 'alternate';
		const expected = await exportWave(orderId);
		const donor = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await donor.close(); });
		const writer = await donor.beginSourceWrite(source.storageKey, source);
		await writer.write([pcm]); await writer.commit();
		const saved = await archive.exportScapeProject(project, donor);
		assert.ok(saved.blob);
		const damaged = await rewriteScapeProjectDocument(saved.blob, (document: unknown) => {
			const raw = document as { timelineAnnotations: Record<string, unknown>[] };
			const [opening] = raw.timelineAnnotations;
			assert.ok(opening);
			if (damage === 'explicit-invalid') opening.opaqueExtensions = ['unreliable'];
			else delete opening.opaqueExtensions;
			if (damage === 'invalid-time') opening.startFrame = -1;
			if (damage === 'competing-id') {
				raw.timelineAnnotations.push({ ...opening, name: 'Competing opening', startFrame: 8, opaqueExtensions: {} });
			}
		});
		const recovery = await controller.actions.project.openScapeFile(new File([damaged], 'Programme.sscape'), ({ kind }) => {
			assert.equal(kind, 'recovery');
			return 'copy';
		}, { recoverOnly: true });
		assert.ok(recovery && typeof recovery === 'object' && 'recoveryChanges' in recovery);
		const changes = recovery.recoveryChanges;
		assert.ok(Array.isArray(changes));
		const result = clipboardProject(controller.project);
		const reopened: unknown = await store.loadProject(result.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		const recoveredSource = reopened.sources.find(({ id }) => id === reopened.clips[0]?.sourceId);
		assert.ok(recoveredSource?.kind === 'audio');
		assert.equal(recoveredSource.contentSha256, source.contentSha256);
		assert.deepEqual(reopened.clips, [{ ...clip, sourceId: recoveredSource.id }]);
		assert.deepEqual(reopened.timelineAnnotations.find(({ id }) => id === 'closing-act'), project.timelineAnnotations[1]);
		assertPcmChannelsEqual(await readCustodyPcm(store, recoveredSource), [pcm], 'recovered PCM with signed zero');
		const restored = reopened.timelineAnnotations.find(({ name }) => name === 'Opening');
		assert.deepEqual(restored, preserved ? project.timelineAnnotations[0] : undefined);
		if (damage === 'competing-id') assert.equal(reopened.timelineAnnotations.find(({ id }) => id === 'opening-act')?.name, 'Competing opening');
		const markers = (changes as readonly ProjectRecoveryChange[]).filter(({ path }) => path.startsWith('timelineAnnotations'));
		assert.deepEqual(markers.map(({ path }) => path), [preserved ? 'timelineAnnotations[0].opaqueExtensions' : 'timelineAnnotations[0]']);
		if (preserved) assert.deepEqual(reopened.masteringSequences, project.masteringSequences);
		const actual = await exportWave(orderId);
		assert.ok(actual.get('cue '));
		assert.ok(actual.get('data'));
		assert.deepEqual(actual.get('cue '), expected.get('cue '), 'exact WAV cue order and sample offsets');
		assert.deepEqual(actual.get('data'), expected.get('data'), 'exact WAV samples');
	});
}

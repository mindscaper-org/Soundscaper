/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { parseRiffMarkers } from '../src/common/editor/riff-markers.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody, independentlyHashPcm } from './helpers/audio-render-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { readRiffChunks } from './helpers/read-riff-chunks.ts';
import { readWavePcm } from './helpers/read-wave-pcm.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';
import { dataViewOf } from '../src/common/foundation/data-view.ts';

for (const damage of ['unrelated-metadata', 'numeric-title', 'object-title', 'invalid-entry-metadata', 'missing-region',
	'wrong-owner', 'duplicate-sequence', 'duplicate-entry', 'fades-exceed-region'] as const) {
	void test(`A real Recover Copy keeps the mastering delivery and its RIFF cues after ${damage}`, async context => {
		const donor = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await donor.close(); });
		const { archive, store, controller } = await audioRenderCustody(context);
		const sampleRate = 48_000;
		const pcm = createFixtureSamples(192, (index) => index === 0 ? -0 : (index % 19 - 9) / 16);
		const source = createAudioSource({ id: 'album-mix', frameCount: pcm.length, sampleRate, channelCount: 1,
			contentSha256: independentlyHashPcm([pcm]) });
		const writer = await donor.beginSourceWrite(source.storageKey, source);
		await writer.write([pcm]);
		await writer.commit();
		const clip = createAudioClip({ id: 'album-clip', sourceId: source.id, durationFrames: pcm.length });
		const track = createAudioTrack({ id: 'album-track', clipIds: [clip.id] });
		const base = createSoundscaperProject({ id: 'mastering-entry-title-recovery', sampleRate, masterChannels: 1,
			sources: [source], clips: [clip], tracks: [track] });
		const sequenceId = base.primarySequenceId;
		const otherSequence = { id: 'secondary-timeline', rate: { num: 25, den: 1 }, trackIds: [] };
		const regions = [{ id: 'part-a', name: 'Dialogue originals', startFrame: 64, endFrame: 96 },
			{ id: 'part-b', name: 'Alternate act', startFrame: 128, endFrame: 160 },
			{ id: 'part-c', name: 'Room tone', startFrame: 16, endFrame: 48 }];
		const project = createSoundscaperProject({ ...base, sequences: [...base.sequences, otherSequence],
			timelineAnnotations: regions.map(region => ({ ...region, kind: 'region', anchor: 'sample', sequenceId,
				color: 'blue', batchId: null, opaqueExtensions: {} })),
			masteringSequences: [{ id: 'album', sequenceId, name: 'Final cue order', entries: [
				{ id: 'cue-b', annotationId: 'part-b', title: 'Act II', gapBeforeFrames: 5, fadeInFrames: 2, fadeOutFrames: 3,
					metadata: { performer: 'Ensemble' } },
				{ id: 'cue-a', annotationId: 'part-a', title: null, gapBeforeFrames: 11, fadeInFrames: 2, fadeOutFrames: 1,
					metadata: { performer: 'Narrator' } },
				{ id: 'cue-c', annotationId: 'part-c', title: '', gapBeforeFrames: 3 },
			] }, { id: 'alternate', sequenceId, name: 'Alternate sequence', entries: [{ id: 'alternate-c', annotationId: 'part-c' }] }],
		});
		const saved = await archive.exportScapeProject(project, donor);
		assert.ok(saved.blob);
		const input = await rewriteScapeProjectDocument(saved.blob, (document: unknown) => {
			const raw = document as { masteringSequences: { id: string; sequenceId: string; entries: Record<string, unknown>[] }[];
				metadata: Record<string, unknown> };
			if (damage === 'unrelated-metadata') { raw.metadata.year = 2026; return; }
			const album = raw.masteringSequences[0]!;
			const entry = album.entries[1]!;
			entry.title = damage === 'object-title' ? { value: 'Unreliable title' } : 42;
			if (damage === 'invalid-entry-metadata') entry.metadata = { performer: 1 };
			if (damage === 'missing-region') entry.annotationId = 'unavailable-region';
			if (damage === 'wrong-owner') album.sequenceId = otherSequence.id;
			if (damage === 'duplicate-sequence') raw.masteringSequences.push({ ...album });
			if (damage === 'duplicate-entry') entry.id = album.entries[0]!.id;
			if (damage === 'fades-exceed-region') entry.fadeOutFrames = 33;
		});
		const result = await archive.importScapeProject(input, store, { recover: true });
		const reopened: unknown = await store.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		const repaired = damage === 'numeric-title' || damage === 'object-title';
		const keepsAlbum = repaired || damage === 'unrelated-metadata';
		assert.deepEqual(reopened.masteringSequences, keepsAlbum ? project.masteringSequences : project.masteringSequences.slice(1));
		assert.deepEqual(reopened.timelineAnnotations, project.timelineAnnotations);
		assert.deepEqual(reopened.clips, project.clips);
		assertPcmChannelsEqual(await readCustodyPcm(store, source), [pcm], 'the archived programme');
		const notes = (result.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(({ path }) => path.endsWith('.title')) ?? [];
		assert.deepEqual(notes.map(({ path, reasonCode }) => [path, reasonCode]), repaired
			? [['masteringSequences[0].entries[1].title', 'data-reset']] : []);
		const exportOrder = async (value: typeof project) => {
			await controller.actions.project.open(value);
			const outcome: unknown = await controller.actions.export.start({ format: 'wav', mode: 'mix', sampleRate,
				masteringSequenceId: keepsAlbum ? 'album' : 'alternate', sampleFormat: 'float32', channelMapping: 'preserve', dither: 'none', includeTail: false });
			assert.ok(outcome && typeof outcome === 'object' && 'url' in outcome && typeof outcome.url === 'string');
			try {
				const response = await fetch(outcome.url);
				assert.equal(response.ok, true);
				return new Uint8Array(await response.arrayBuffer());
			} finally { URL.revokeObjectURL(outcome.url); }
		};
		const delivered = await exportOrder(reopened);
		const golden = await exportOrder(project);
		const chunks = readRiffChunks(delivered);
		const markers = parseRiffMarkers(chunks.get('cue ') ?? null, readMarkerAssociations(delivered));
		assert.deepEqual(markers.map(({ label, sampleOffset, sampleLength }) => [label, sampleOffset, sampleLength]), keepsAlbum
			? [['Act II', 5, 32], ['Dialogue originals', 48, 32], ['', 83, 32]] : [['Room tone', 0, 32]]);
		const decoded = readWavePcm(delivered);
		assert.equal(decoded.sampleRate, sampleRate);
		assert.equal(decoded.channels[0]?.length, keepsAlbum ? 115 : 32);
		assertPcmChannelsEqual(decoded.channels, readWavePcm(golden).channels, 'the delivered PCM');
	});
}

function readMarkerAssociations(bytes: Uint8Array): readonly Uint8Array[] {
	const view = dataViewOf(bytes);
	const decoder = new TextDecoder();
	const lists: Uint8Array[] = [];
	for (let offset = 12; offset + 8 <= bytes.byteLength;) {
		const size = view.getUint32(offset + 4, true);
		const start = offset + 8;
		if (size >= 4 && decoder.decode(bytes.subarray(offset, offset + 4)) === 'LIST'
			&& decoder.decode(bytes.subarray(start, start + 4)) === 'adtl') lists.push(bytes.subarray(start + 4, start + size));
		offset = start + size + size % 2;
	}
	return lists;
}

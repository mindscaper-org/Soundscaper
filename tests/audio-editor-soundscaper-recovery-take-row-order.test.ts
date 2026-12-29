/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody, independentlyHashPcm } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;

for (const damage of ['reordered-takes', 'reordered-same-lane', 'duplicate-take', 'foreign-lane', 'invalid-window',
	'reordered-lanes', 'competing-group'] as const) {
	void test(`Recover Copy retains the recorded comp only when the saved take rows can be reordered after ${damage}`, async context => {
		const { archive, controller, store } = await audioRenderCustody(context);
		const donor = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await donor.close(); });
		const media = await Promise.all(['lead', 'pickup', 'guide'].map(async (id, index) => {
			const pcm = createFixtureSamples(16, (frame) => frame === 0 ? -0 : (index + 1) * (frame - 10) / 32);
			const source = createAudioSource({ id, sampleRate: SAMPLE_RATE, frameCount: pcm.length, channelCount: 1,
				contentSha256: independentlyHashPcm([pcm]) });
			const writer = await donor.beginSourceWrite(source.storageKey, source);
			await writer.write([pcm]); await writer.commit();
			return { source, pcm };
		}));
		const [lead, pickup, guide] = media;
		assert.ok(lead && pickup && guide);
		const track = createAudioTrack({ id: 'performance' });
		const sequenceId = 'running-order';
		const pickupLane = damage === 'reordered-same-lane' ? 'lead-lane' : 'pickup-lane';
		const laneOrder = [...new Set(['lead-lane', pickupLane])];
		const group = {
			id: 'programme', sequenceId, trackId: track.id, startSample: 96, endSample: 104,
			laneOrder, lanes: laneOrder.map(id => ({ id })),
			takes: [
				{ id: 'take-lead', laneId: 'lead-lane', sourceId: lead.source.id, startSample: 96, endSample: 104, sourceStartSample: 1 },
				{ id: 'take-pickup', laneId: pickupLane, sourceId: pickup.source.id, startSample: 96, endSample: 104, sourceStartSample: 2 },
			],
			compRegions: [
				{ id: 'opening', takeId: 'take-lead', startSample: 96, endSample: 100 },
				{ id: 'closing', takeId: 'take-pickup', startSample: 100, endSample: 104 },
			],
		};
		const independent = {
			id: 'independent-group', sequenceId, trackId: track.id, startSample: 112, endSample: 120,
			laneOrder: ['guide-lane'], lanes: [{ id: 'guide-lane' }],
			takes: [{ id: 'guide-take', laneId: 'guide-lane', sourceId: guide.source.id,
				startSample: 112, endSample: 120, sourceStartSample: 0 }],
			compRegions: [{ id: 'independent-region', takeId: 'guide-take', startSample: 112, endSample: 120 }],
		};
		const competing = { id: 'overlapping-comp', sequenceId, trackId: track.id, startSample: 98, endSample: 106,
			laneOrder: ['alternate-lane'], lanes: [{ id: 'alternate-lane' }],
			takes: [{ id: 'alternate-take', laneId: 'alternate-lane', sourceId: guide.source.id,
				startSample: 98, endSample: 106, sourceStartSample: 0 }],
			compRegions: [{ id: 'alternate-region', takeId: 'alternate-take', startSample: 98, endSample: 106 }],
		};
		const project = createSoundscaperProject({
			id: 'comp-take-order', sampleRate: SAMPLE_RATE, tracks: [track], sources: media.map(({ source }) => source),
			primarySequenceId: sequenceId, sequences: [{ id: sequenceId, trackIds: [track.id] }], takeGroups: [group, independent],
		});
		const saved = await archive.exportScapeProject(project, donor);
		assert.ok(saved.blob);
		const damaged = await rewriteScapeProjectDocument(saved.blob, (document: unknown) => {
			const raw = document as { takeGroups: { takes: Record<string, unknown>[]; lanes: unknown[] }[] };
			const ordered = raw.takeGroups[0];
			assert.ok(ordered);
			const [first, second] = ordered.takes.reverse();
			assert.ok(first && second);
			if (damage === 'duplicate-take') first.id = second.id;
			if (damage === 'foreign-lane') first.laneId = 'foreign-lane';
			if (damage === 'invalid-window') first.sourceStartSample = 16;
			if (damage === 'reordered-lanes') ordered.lanes.reverse();
			if (damage === 'competing-group') raw.takeGroups.splice(1, 0, competing);
		});
		const recovery = await controller.actions.project.openScapeFile(new File([damaged], 'Programme.sscape'), ({ kind }) => {
			assert.equal(kind, 'recovery');
			return 'copy';
		}, { recoverOnly: true });
		assert.ok(recovery && typeof recovery === 'object' && 'recoveryChanges' in recovery);
		const recoveryChanges = recovery.recoveryChanges;
		assert.ok(Array.isArray(recoveryChanges));
		const actual = clipboardProject(controller.project);
		assert.notEqual(actual.id, project.id);
		assert.deepEqual(clipboardProject(await store.loadProject(actual.id)), actual);
		const keepsComp = damage === 'reordered-takes' || damage === 'reordered-same-lane';
		assert.deepEqual(actual.takeGroups, keepsComp ? project.takeGroups
			: damage === 'competing-group' ? [competing, independent] : [independent]);
		assertPcmChannelsEqual(await readCustodyPcm(store, guide.source), [guide.pcm], 'unchanged independent signed-zero PCM');
		const reports = (recoveryChanges as readonly ProjectRecoveryChange[]).filter(({ path }) => path.endsWith('.takes'));
		assert.deepEqual(reports.map(({ path, reasonCode }) => [path, reasonCode]), keepsComp ? [['takeGroups[0].takes', 'data-reset']] : []);
		if (!keepsComp) return;
		assertPcmChannelsEqual(await readCustodyPcm(store, lead.source), [lead.pcm], 'retained lead take PCM');
		assertPcmChannelsEqual(await readCustodyPcm(store, pickup.source), [pickup.pcm], 'retained pickup take PCM');
		await controller.actions.takeComp.flatten(group.id);
		const flattened = clipboardProject(controller.project);
		assert.deepEqual(flattened.takeGroups, [independent]);
		const clip = flattened.clips[0];
		assert.ok(clip?.kind === 'audio');
		assert.deepEqual([clip.timelineStartFrame, clip.durationFrames, clip.sourceStartFrame], [96, 8, 0]);
		const source = flattened.sources.find(candidate => candidate.id === clip.sourceId);
		assert.ok(source?.kind === 'audio');
		assertPcmChannelsEqual(await readCustodyPcm(store, source),
			[Float32Array.of(...lead.pcm.subarray(1, 5), ...pickup.pcm.subarray(6, 10))], 'Flatten uses the exact original edited source windows');
	});
}

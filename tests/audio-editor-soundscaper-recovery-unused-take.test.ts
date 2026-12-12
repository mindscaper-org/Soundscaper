/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { MediaSourceLeaf } from '../src/common/editor/project-media-types.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import type { TakeCompDocumentGroup } from '../src/common/editor/take-comp-document-v17.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { assertPcmChannelsEqual, assertPcmSamplesEqual } from './helpers/assert-pcm-samples.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createCycleProducedTakeFixture } from './helpers/cycle-produced-take-fixture.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';

for (const damage of ['unrelated-metadata', 'negative-unused-offset', 'another-take-in-lane', 'negative-used-offset', 'duplicate-lane-id',
	'competing-group', 'wrong-sequence', 'other-invalid-range'] as const) {
	void test(`A real Recover Copy preserves admitted recorded audio after ${damage}`, async context => {
		const cycle = await createCycleProducedTakeFixture();
		context.after(async () => { await cycle.store.close(); });
		const { archive, store, controller } = await audioRenderCustody(context);
		const recorded = cycle.project.takeGroups[0];
		assert.ok(recorded);
		const [selected, unused] = recorded.takes;
		assert.ok(selected && unused);
		const keepsOtherLane = damage === 'another-take-in-lane';
		const authored = { ...recorded, compRegions: [{ id: 'authored-vocal', takeId: selected.id, startSample: 96, endSample: 104 }],
			takes: keepsOtherLane ? [...recorded.takes, { ...unused, id: `${unused.id}-alternate` }] : recorded.takes };
		const sibling = separateGroup(recorded, 'independent-comp', 16);
		const competing = separateGroup(recorded, 'competing-comp', 0);
		const { id, sampleRate, sources, tracks, sequences, primarySequenceId } = cycle.project;
		const project = createSoundscaperProject({ id, sampleRate, sources, tracks, sequences, primarySequenceId, takeGroups: [authored, sibling] });
		const saved = await archive.exportScapeProject(project, cycle.store);
		assert.ok(saved.blob);
		const input = await rewriteScapeProjectDocument(saved.blob, (document: unknown) => {
			const raw = document as { metadata: Record<string, unknown>; takeGroups: (Record<string, unknown> & {
				takes: Record<string, unknown>[]; lanes: Record<string, unknown>[]; compRegions: Record<string, unknown>[];
			})[] };
			if (damage === 'unrelated-metadata') { raw.metadata.year = 2026; return; }
			const group = raw.takeGroups[0]!;
			const take = group.takes[1]!;
			take.sourceStartSample = -1;
			if (damage === 'negative-used-offset') group.compRegions[0]!.takeId = unused.id;
			if (damage === 'duplicate-lane-id') group.lanes[1]!.id = selected.laneId;
			if (damage === 'competing-group') raw.takeGroups.splice(1, 0, structuredClone(competing));
			if (damage === 'wrong-sequence') group.sequenceId = 'different-sequence';
			if (damage === 'other-invalid-range') take.endSample = 95;
		});
		const result = await archive.importScapeProject(input, store, { recover: true });
		const reopened: unknown = await store.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(reopened.sources, project.sources);
		for (const { source, channels } of cycle.pcm) {
			const admitted: MediaSourceLeaf | undefined = reopened.sources.find(candidate => candidate.id === source.id);
			assert.ok(admitted?.kind === 'audio');
			assertPcmChannelsEqual(await readCustodyPcm(store, admitted), channels.map(channel => Float32Array.from(channel)), source.id);
		}
		const repaired = damage === 'negative-unused-offset' || keepsOtherLane;
		const keepsAuthored = repaired || damage === 'unrelated-metadata';
		const expected = repaired ? { ...authored, takes: authored.takes.filter(take => take.id !== unused.id),
			laneOrder: keepsOtherLane ? authored.laneOrder : [selected.laneId],
			lanes: keepsOtherLane ? authored.lanes : authored.lanes.filter(lane => lane.id === selected.laneId) } : authored;
		const restored = keepsAuthored ? [expected, sibling] : damage === 'competing-group' ? [competing, sibling] : [sibling];
		assert.deepEqual(reopened.takeGroups, restored);
		const changes = result.recoveryChanges as readonly ProjectRecoveryChange[] | undefined;
		assert.deepEqual(changes?.filter(({ path }) => path.includes('.takes[')).map(({ path, reasonCode }) => [path, reasonCode]),
			repaired ? [['takeGroups[0].takes[1]', 'data-reset']] : []);
		if (!keepsAuthored) return;
		await controller.actions.project.open(reopened);
		await controller.actions.takeComp.flatten(authored.id);
		const flattened = clipboardProject(controller.project);
		assert.deepEqual(flattened.takeGroups, [sibling]);
		const clip = flattened.clips[0];
		assert.ok(clip?.kind === 'audio');
		assert.deepEqual([clip.timelineStartFrame, clip.durationFrames], [96, 8]);
		const source = flattened.sources.find(candidate => candidate.id === clip.sourceId);
		assert.ok(source?.kind === 'audio');
		const [output] = await readCustodyPcm(store, source);
		assert.ok(output);
		const expectedPcm = cycle.pcm.find(item => item.source.id === selected.sourceId)?.channels[0];
		assert.ok(expectedPcm);
		const samples = output.map(sample => Math.abs(sample) <= Number.EPSILON ? 0 : sample);
		assertPcmSamplesEqual(samples, Float32Array.from(expectedPcm), 'native Flatten output');
	});
}

function separateGroup(group: TakeCompDocumentGroup, id: string, frames: number) {
	return { ...group, id, startSample: group.startSample + frames, endSample: group.endSample + frames,
		laneOrder: group.laneOrder.map(laneId => `${id}-${laneId}`),
		lanes: group.lanes.map(lane => ({ id: `${id}-${lane.id}` })),
		takes: group.takes.map(take => ({ ...take, id: `${id}-${take.id}`, laneId: `${id}-${take.laneId}`,
			startSample: take.startSample + frames, endSample: take.endSample + frames })),
		compRegions: group.compRegions.map(region => ({ ...region, id: `${id}-${region.id}`, takeId: `${id}-${region.takeId}`,
			startSample: region.startSample + frames, endSample: region.endSample + frames })),
	};
}

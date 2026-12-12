/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { MediaSourceLeaf } from '../src/common/editor/project-media-types.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { projectTakeCompDocumentGroupToCore, type TakeCompDocumentGroup } from '../src/common/editor/take-comp-document-v17.ts';
import { planTakeCompFlatten } from '../src/common/editor/take-comp-domain.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { assertPcmChannelsEqual, assertPcmSamplesEqual } from './helpers/assert-pcm-samples.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createCycleProducedTakeFixture } from './helpers/cycle-produced-take-fixture.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';

for (const damage of ['unrelated-metadata', 'invalid-end', 'duplicate-region-id', 'overlapping-start', 'competing-group'] as const) {
	void test(`A real Recover Copy retains admitted recorded comp regions after ${damage}`, async context => {
		const cycle = await createCycleProducedTakeFixture();
		context.after(async () => { await cycle.store.close(); });
		const { archive, store, controller } = await audioRenderCustody(context);
		const saved = cycle.project;
		const recorded = saved.takeGroups[0];
		assert.ok(recorded);
		const [a, b] = recorded.takes;
		assert.ok(a && b);
		const group = {
			...recorded,
			compRegions: [
				{ id: 'authored-head', takeId: a.id, startSample: 96, endSample: 98 },
				{ id: 'authored-middle', takeId: b.id, startSample: 98, endSample: 101 },
				{ id: 'authored-tail', takeId: a.id, startSample: 101, endSample: 104 },
			],
		};
		const independent = offsetGroup(recorded, 'independent-comp', 16);
		const competing = offsetGroup(recorded, 'competing-comp', 0);
		const project = createSoundscaperProject({ id: saved.id, sampleRate: saved.sampleRate, sources: saved.sources,
			tracks: saved.tracks, sequences: saved.sequences, primarySequenceId: saved.primarySequenceId, takeGroups: [group, independent] });
		const [authored, sibling] = project.takeGroups;
		assert.ok(authored && sibling);
		const exportResult = await archive.exportScapeProject(project, cycle.store);
		assert.ok(exportResult.blob);
		const input = await rewriteScapeProjectDocument(exportResult.blob, (value: unknown) => {
			const raw = value as { metadata: Record<string, unknown>; takeGroups: { compRegions: Record<string, unknown>[] }[] };
			if (damage === 'unrelated-metadata') raw.metadata.year = 2026;
			else {
				const middle = raw.takeGroups[0]!.compRegions[1]!;
				middle.endSample = 200;
				if (damage === 'duplicate-region-id') middle.id = raw.takeGroups[0]!.compRegions[0]!.id;
				if (damage === 'overlapping-start') middle.startSample = 97;
				if (damage === 'competing-group') raw.takeGroups.splice(1, 0, competing);
			}
		});
		const result = await archive.importScapeProject(input, store, { recover: true });
		const reopened: unknown = await store.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		const retainsAuthored = damage === 'invalid-end' || damage === 'unrelated-metadata';
		const expected = damage === 'invalid-end' ? { ...authored, compRegions: [authored.compRegions[0], authored.compRegions[2]] }
			: damage === 'competing-group' ? competing : authored;
		assert.deepEqual(reopened.takeGroups, retainsAuthored || damage === 'competing-group' ? [expected, sibling] : [sibling]);
		assert.deepEqual(reopened.sources, project.sources);
		const repair = (result.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(change => change.path.includes('.compRegions'));
		assert.deepEqual(repair?.map(change => change.path), damage === 'invalid-end' ? ['takeGroups[0].compRegions[1]'] : []);
		for (const { source, channels } of cycle.pcm) {
			const audio: MediaSourceLeaf | undefined = reopened.sources.find(candidate => candidate.id === source.id);
			assert.ok(audio?.kind === 'audio');
			assertPcmChannelsEqual(await readCustodyPcm(store, audio), channels.map(channel => Float32Array.from(channel)), source.id);
		}
		if (!retainsAuthored) return;
		const repaired = reopened.takeGroups[0];
		assert.ok(repaired);
		const plan = planTakeCompFlatten(projectTakeCompDocumentGroupToCore(repaired), { operationId: 'flatten-proof', outputId: 'output' });
		assert.deepEqual(plan.segments.map(segment => [segment.kind, segment.startSample, segment.endSample]),
			[['take', 96, 98], [damage === 'invalid-end' ? 'silence' : 'take', 98, 101], ['take', 101, 104]]);
		await controller.actions.project.open(reopened);
		await controller.actions.takeComp.flatten(repaired.id);
		const flattened = clipboardProject(controller.project);
		assert.deepEqual(flattened.takeGroups, [sibling]);
		const clip = flattened.clips[0];
		assert.ok(clip?.kind === 'audio');
		assert.deepEqual([clip.timelineStartFrame, clip.durationFrames], [96, 8]);
		const source = flattened.sources.find(candidate => candidate.id === clip.sourceId);
		assert.ok(source?.kind === 'audio');
		const output = await readCustodyPcm(store, source);
		assert.ok(output[0]);
		// The SDK places a tiny rounding residue at an otherwise silent boundary.
		const rendered = output[0].map(sample => Math.abs(sample) <= Number.EPSILON ? 0 : sample);
		const gap = damage === 'invalid-end' ? [0, 0, 0] : [-0.875, 1, -0.125];
		assertPcmSamplesEqual(rendered, Float32Array.of(0.125, -0.25, ...gap, -0.5, 0.25, 0), 'native Flatten output');
	});
}

function offsetGroup(group: TakeCompDocumentGroup, id: string, frames: number) {
	return { ...group, id, startSample: group.startSample + frames, endSample: group.endSample + frames,
		laneOrder: group.laneOrder.map(laneId => `${id}-${laneId}`),
		lanes: group.lanes.map(lane => ({ id: `${id}-${lane.id}` })),
		takes: group.takes.map(take => ({ ...take, id: `${id}-${take.id}`, laneId: `${id}-${take.laneId}`,
			startSample: take.startSample + frames, endSample: take.endSample + frames })),
		compRegions: group.compRegions.map(region => ({ ...region, id: `${id}-${region.id}`, takeId: `${id}-${region.takeId}`,
			startSample: region.startSample + frames, endSample: region.endSample + frames })),
	};
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { projectTakeCompDocumentGroupToCore } from '../src/common/editor/take-comp-document-v17.ts';
import { planTakeCompFlatten } from '../src/common/editor/take-comp-domain.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProjectRecoveryActions } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createCycleProducedTakeFixture } from './helpers/cycle-produced-take-fixture.ts';

for (const damage of [
	'unrelated-metadata', 'missing-order', 'earlier-omitted-group', 'conflicting-lanes', 'explicit-invalid-order', 'intact-overlapping-group', 'unavailable-pcm',
] as const) {
	void test(`Recover Copy reopens a playable recorded comp after ${damage}`, async context => {
		const store = createSoundscaperEphemeralProjectStore();
		const fixture = await createCycleProducedTakeFixture();
		context.after(async () => { await store.close(); await fixture.store.close(); });
		const saved = fixture.project;
		const draft = createSoundscaperProject({ id: saved.id, sampleRate: saved.sampleRate, sources: saved.sources,
			tracks: saved.tracks, sequences: saved.sequences, primarySequenceId: saved.primarySequenceId, takeGroups: saved.takeGroups });
		const original = draft.takeGroups[0];
		assert.ok(original);
		const [a, b] = original.takes;
		assert.ok(a && b);
		const project = applySoundscaperProjectCommand(draft, { type: 'take-comp/group-update', groupId: original.id,
			group: { ...original, compRegions: [{ id: 'authored-first', takeId: a.id, startSample: 96, endSample: 100 },
				{ id: 'authored-second', takeId: b.id, startSample: 100, endSample: 104 }] },
		});
		const group = project.takeGroups[0];
		assert.ok(group);
		const request = { operationId: 'flatten-recovered', outputId: 'flattened-audio' };
		const authoredPlan = planTakeCompFlatten(projectTakeCompDocumentGroupToCore(group), request);
		assert.deepEqual(authoredPlan.segments.map(segment => [segment.kind, segment.startSample, segment.endSample]),
			[['take', 96, 100], ['take', 100, 104]]);
		for (const { source, channels } of fixture.pcm) {
			if (damage === 'unavailable-pcm' && source.id === b.sourceId) continue;
			const writer = await store.beginSourceWrite(source.storageKey, source);
			await writer.write(channels.map(channel => Float32Array.from(channel)));
			await writer.commit({ chunkFrames: source.chunkFrames, sampleRate: source.sampleRate, channelCount: source.channelCount });
		}
		const { laneOrder, ...withoutOrder } = group;
		assert.deepEqual(laneOrder, group.lanes.map(({ id }) => id));
		const competing = { ...group, id: 'competing-take-group', laneOrder: laneOrder.map(id => `${id}-other`),
			lanes: group.lanes.map(lane => ({ id: `${lane.id}-other` })),
			takes: group.takes.map(take => ({ ...take, id: `${take.id}-other`, laneId: `${take.laneId}-other` })),
			compRegions: group.compRegions.map(region => ({ ...region, id: `${region.id}-other`, takeId: `${region.takeId}-other` })),
		};
		const broken = damage === 'conflicting-lanes' ? { ...withoutOrder, lanes: [...group.lanes].reverse() }
			: damage === 'explicit-invalid-order' ? { ...group, laneOrder: [] } : withoutOrder;
		const missingSource = { ...project.sources[0]!, id: 'missing-take-source', storageKey: 'missing-take-source' };
		const earlier = { ...group, id: 'earlier-take-group', startSample: 88, endSample: 96,
			laneOrder: ['earlier-lane'], lanes: [{ id: 'earlier-lane' }], takes: [{ ...a, id: 'earlier-take',
				laneId: 'earlier-lane', sourceId: missingSource.id, startSample: 88, endSample: 96 }],
			compRegions: [{ id: 'earlier-comp', takeId: 'earlier-take', startSample: 88, endSample: 96 }],
		};
		const damaged = damage === 'earlier-omitted-group' ? { ...project, sources: [...project.sources, missingSource], takeGroups: [earlier, broken] }
			: damage === 'unrelated-metadata' ? { ...project, metadata: { damaged: true } }
				: { ...project, takeGroups: [broken, ...(damage === 'intact-overlapping-group' ? [competing] : [])] };
		await store.saveProject(project);
		assert.throws(() => validateSoundscaperProject(damaged));
		store.memory.projects.set(project.id, damaged);
		const recovery = createSoundscaperProjectRecoveryActions(store);
		const inspection = await recovery.inspect(project.id);
		assert.equal(inspection.candidates[0]?.status, 'repairable');
		const recovered = await recovery.recover(inspection, 0);
		const reopened: unknown = await store.loadProject(recovered.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(store.memory.projects.get(project.id), damaged);
		const orderReports = recovered.changes.filter(({ path }) => path.endsWith('.laneOrder'));
		if (damage === 'conflicting-lanes' || damage === 'explicit-invalid-order' || damage === 'unavailable-pcm') {
			assert.deepEqual(reopened.takeGroups, []);
			assert.deepEqual(reopened.sources, []);
			assert.deepEqual(orderReports, []);
			return;
		}
		if (damage === 'intact-overlapping-group') {
			assert.deepEqual(reopened.takeGroups, [competing]);
			assert.deepEqual(orderReports, []);
			return;
		}
		const reopenedGroup = reopened.takeGroups[0];
		assert.ok(reopenedGroup);
		assert.deepEqual(reopenedGroup, group);
		assert.deepEqual(reopened.sources, project.sources);
		assert.deepEqual(planTakeCompFlatten(projectTakeCompDocumentGroupToCore(reopenedGroup), request), authoredPlan);
		for (const { source, channels } of fixture.pcm) {
			const available: number[] = [];
			for await (const chunk of store.readSourceChunks(source.storageKey)) available.push(...chunk.channels[0]!);
			assert.deepEqual(available, channels[0]);
		}
		const slot = damage === 'earlier-omitted-group' ? 1 : 0;
		assert.deepEqual(orderReports.map(({ path, reasonCode }) => [path, reasonCode]), damage === 'unrelated-metadata'
			? [] : [[`takeGroups[${String(slot)}].laneOrder`, 'data-reset']]);
	});
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { assertPcmChannelsEqual, assertPcmSamplesEqual } from './helpers/assert-pcm-samples.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createCycleProducedTakeFixture } from './helpers/cycle-produced-take-fixture.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

for (const damage of ['unrelated-metadata', 'missing-owner', 'duplicate-id', 'overlap', 'overlap-only'] as const) {
	void test(`A real Recover Copy admits intact take groups in order after ${damage}`, async context => {
		const cycle = await createCycleProducedTakeFixture();
		context.after(async () => { await cycle.store.close(); });
		const { archive, store, controller } = await audioRenderCustody(context);
		const recorded = cycle.project.takeGroups[0];
		assert.ok(recorded);
		const makeGroup = (index: number, offset = 0) => {
			const savedTake = recorded.takes[index % recorded.takes.length]!;
			const prefix = `comp-${String(index)}`;
			const startSample = recorded.startSample + index * 16 + offset;
			const endSample = startSample + (recorded.endSample - recorded.startSample);
			const laneId = `${prefix}-lane`;
			const takeId = `${prefix}-take`;
			return { ...recorded, id: prefix, startSample, endSample, laneOrder: [laneId], lanes: [{ id: laneId }],
				takes: [{ ...savedTake, id: takeId, laneId, startSample, endSample }],
				compRegions: [{ id: `${prefix}-selected`, startSample, endSample, takeId }],
			};
		};
		const count = 48;
		const damagedSlot = 37;
		const deferredSlot = 8;
		const healthy = damage === 'unrelated-metadata';
		const deferred = !healthy && damage !== 'overlap-only';
		const { id, sampleRate, sources, tracks, sequences, primarySequenceId } = cycle.project;
		const project = createSoundscaperProject({ id, sampleRate, sources, tracks, sequences, primarySequenceId,
			takeGroups: createFixtureArray(count, (index) => makeGroup(index)),
		});
		const saved = await archive.exportScapeProject(project, cycle.store);
		assert.ok(saved.blob);
		const input = await rewriteScapeProjectDocument(saved.blob, (document: unknown) => {
			const raw = document as { metadata: Record<string, unknown>; takeGroups: Record<string, unknown>[] };
			if (healthy) { raw.metadata.year = 2026; return; }
			if (deferred) delete raw.takeGroups[deferredSlot]!.laneOrder;
			if (damage === 'missing-owner') raw.takeGroups[damagedSlot]!.trackId = 'unavailable-track';
			if (damage === 'duplicate-id') raw.takeGroups[damagedSlot]!.id = raw.takeGroups[2]!.id;
			if (damage === 'overlap' || damage === 'overlap-only') raw.takeGroups[damagedSlot] = makeGroup(damagedSlot, -12);
		});
		let partialDrafts = 0;
		let takeCopies = 0;
		const clone = globalThis.structuredClone;
		const measured = context.mock.method(globalThis, 'structuredClone', <Value>(value: Value, options?: StructuredSerializeOptions): Value => {
			if (value && typeof value === 'object' && 'id' in value && value.id === project.id
				&& 'takeGroups' in value && Array.isArray(value.takeGroups)
				&& value.takeGroups.length > 0 && value.takeGroups.length < count) ++partialDrafts;
			return clone(value, options);
		});
		const filter = Array.prototype.filter;
		Array.prototype.filter = new Proxy(filter, {
			apply(target, receiver: unknown, args: unknown[]) {
				const first: unknown = Array.isArray(receiver) ? receiver[0] : null;
				if (healthy && Array.isArray(receiver) && first && typeof first === 'object' && 'laneId' in first && 'sourceId' in first
					&& new Error().stack?.includes('at repairSoundscaperRecoveryTakeMedia')) takeCopies += receiver.length;
				return Reflect.apply(target, receiver, args) as unknown;
			},
		});
		const copy = await archive.importScapeProject(input, store, { recover: true }).finally(() => {
			Array.prototype.filter = filter;
			measured.mock.restore();
		});
		const reopened: unknown = await store.loadProject(copy.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(reopened.takeGroups, healthy ? project.takeGroups : project.takeGroups.filter((_, index) => index !== damagedSlot));
		assert.deepEqual(reopened.sources, project.sources);
		const changes = (copy.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(({ path }) => path.startsWith('takeGroups')) ?? [];
		assert.deepEqual(changes.map(({ path }) => path), [
			...(healthy ? [] : [`takeGroups[${String(damagedSlot)}]`]),
			...(deferred ? [`takeGroups[${String(deferredSlot)}].laneOrder`] : []),
		]);
		for (const { source, channels } of cycle.pcm) {
			assertPcmChannelsEqual(await readCustodyPcm(store, source), channels.map(channel => Float32Array.from(channel)), source.id);
		}
		const group = reopened.takeGroups.at(-1);
		assert.ok(group);
		await controller.actions.project.open(reopened);
		await controller.actions.takeComp.flatten(group.id);
		const flattened = clipboardProject(controller.project);
		assert.deepEqual(flattened.takeGroups, reopened.takeGroups.slice(0, -1));
		const [clip] = flattened.clips;
		assert.ok(clip?.kind === 'audio');
		assert.deepEqual([clip.timelineStartFrame, clip.durationFrames], [group.startSample, group.endSample - group.startSample]);
		const source = flattened.sources.find(candidate => candidate.id === clip.sourceId);
		const original = cycle.pcm.find(item => item.source.id === group.takes[0]?.sourceId);
		assert.ok(source?.kind === 'audio' && original);
		const [output] = await readCustodyPcm(store, source);
		assert.ok(output);
		assertPcmSamplesEqual(output.map(sample => Math.abs(sample) <= Number.EPSILON ? 0 : sample),
			Float32Array.from(original.channels[0]!), 'native Flatten output');
		assert.ok(partialDrafts <= (healthy ? 0 : 25), `cloned ${String(partialDrafts)} partial take group drafts`);
		assert.equal(takeCopies, 0, 'media recovery should reuse take lists when every source is available');
	});
}

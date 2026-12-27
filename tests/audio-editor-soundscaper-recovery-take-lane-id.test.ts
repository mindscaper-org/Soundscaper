/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { unzipSync, zipSync } from 'fflate';
import { createAudioSource } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual, assertPcmSamplesEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody, independentlyHashPcm } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createCycleProducedTakeFixture } from './helpers/cycle-produced-take-fixture.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';

for (const damage of ['unrelated-metadata', 'missing-lane-id', 'explicit-invalid-lane-id', 'ambiguous-lanes',
	'wrong-lane-order', 'invalid-audio-extent', 'only-lane-after-media-loss', 'competing-lane-after-media-loss', 'bad-selected-body',
	'missing-lane-inventory', 'missing-lane-inventory-with-incomplete-order', 'missing-lane-inventory-with-unavailable-competitor',
	'explicit-empty-lane-inventory', 'missing-order-after-media-loss', 'missing-order-after-earlier-group-loss', 'invalid-order-after-media-loss',
	'malformed-lane-after-media-loss', 'malformed-order-entry-after-media-loss', 'malformed-take-lane-after-media-loss',
	'malformed-comp-reference-after-media-loss', 'invalid-unused-take-source', 'invalid-selected-take-source',
	'invalid-source-with-competing-take'] as const) {
	void test(`A real Recover Copy can flatten the exact comp after ${damage}`, async context => {
		const cycle = await createCycleProducedTakeFixture();
		context.after(async () => { await cycle.store.close(); });
		const { archive, store, controller } = await audioRenderCustody(context);
		const recorded = cycle.project.takeGroups[0];
		assert.ok(recorded);
		const [selected, other] = recorded.takes;
		assert.ok(selected && other);
		const missingInventory = damage.startsWith('missing-lane-inventory');
		const losesEarlierGroup = damage === 'missing-order-after-earlier-group-loss';
		const missingOrder = damage === 'missing-order-after-media-loss' || losesEarlierGroup;
		const damagedOrder = missingOrder || damage === 'invalid-order-after-media-loss';
		const malformedReference = damage.startsWith('malformed-');
		const losesOtherTake = damagedOrder || malformedReference || damage === 'only-lane-after-media-loss';
		const invalidSource = damage === 'invalid-unused-take-source' || damage === 'invalid-selected-take-source'
			|| damage === 'invalid-source-with-competing-take';
		const hasTwoLanes = damage === 'ambiguous-lanes' || losesOtherTake || missingInventory || invalidSource;
		const authored = { ...recorded, laneOrder: hasTwoLanes ? recorded.laneOrder : [selected.laneId],
			lanes: hasTwoLanes ? recorded.lanes : [{ id: selected.laneId }], takes: hasTwoLanes ? recorded.takes : [selected],
			compRegions: [{ id: 'authored-vocal', takeId: selected.id, startSample: 96, endSample: 104 }] };
		const { id, sampleRate, tracks, sequences, primarySequenceId } = cycle.project;
		const independentPcm = Float32Array.of(-0, 0.125, -0.5, 0.25, 0.5, -0.25, 1, -1);
		const independent = createAudioSource({ id: 'separate-recording', frameCount: independentPcm.length, sampleRate,
			channelCount: 1, contentSha256: independentlyHashPcm([independentPcm]) });
		const writer = await cycle.store.beginSourceWrite(independent.storageKey, independent);
		await writer.write([independentPcm]);
		await writer.commit();
		const sibling = { ...recorded, id: 'independent-group', startSample: 112, endSample: 120,
			laneOrder: ['independent-lane'], lanes: [{ id: 'independent-lane' }],
			takes: [{ ...other, id: 'independent-take', laneId: 'independent-lane', sourceId: independent.id, startSample: 112, endSample: 120 }],
			compRegions: [{ id: 'independent-selection', takeId: 'independent-take', startSample: 112, endSample: 120 }],
		};
		const sources = [...cycle.pcm.map(({ source, channels }) => ({ ...source,
			contentSha256: independentlyHashPcm(channels.map(channel => Float32Array.from(channel)), source.chunkFrames) })), independent];
		const earlier = { ...sibling, id: 'early-group', startSample: 80, endSample: 88,
			laneOrder: ['early-lane'], lanes: [{ id: 'early-lane' }],
			takes: [{ ...other, id: 'early-take', laneId: 'early-lane', startSample: 80, endSample: 88 }], compRegions: [],
		};
		const takeGroups = losesEarlierGroup ? [earlier, authored, sibling] : [authored, sibling];
		const project = createSoundscaperProject({ id, sampleRate, sources, tracks, sequences, primarySequenceId, takeGroups });
		const compSlot = losesEarlierGroup ? 1 : 0;
		const savedSibling = project.takeGroups.at(-1);
		assert.ok(savedSibling);
		const saved = await archive.exportScapeProject(project, cycle.store);
		assert.ok(saved.blob);
		let input = await rewriteScapeProjectDocument(saved.blob, (document: unknown) => {
			const raw = document as { metadata: Record<string, unknown>;
				takeGroups: (Record<string, unknown> & { takes: Record<string, unknown>[] })[] };
			if (damage === 'unrelated-metadata') { raw.metadata.year = 2026; return; }
			const group = raw.takeGroups[compSlot]!;
			if (invalidSource) {
				if (damage === 'invalid-selected-take-source') group.takes[0]!.sourceId = [selected.sourceId];
				else group.takes[1]!.sourceId = [other.sourceId];
				if (damage === 'invalid-source-with-competing-take') {
					raw.takeGroups.push({ ...raw.takeGroups[1]!, id: 'unavailable-competitor',
						startSample: 128, endSample: 136, laneOrder: ['competing-lane'], lanes: [{ id: 'competing-lane' }],
						takes: [{ ...other, sourceId: 'unavailable-source', laneId: 'competing-lane', startSample: 128, endSample: 136 }],
						compRegions: [],
					});
				}
				return;
			}
			if (malformedReference) {
				const value = { toString: null };
				if (damage === 'malformed-lane-after-media-loss') group.lanes = [{ id: value }, { id: other.laneId }];
				if (damage === 'malformed-order-entry-after-media-loss') group.laneOrder = [value, other.laneId];
				if (damage === 'malformed-take-lane-after-media-loss') group.takes[0]!.laneId = value;
				if (damage === 'malformed-comp-reference-after-media-loss') {
					group.compRegions = [{ ...authored.compRegions[0], takeId: value }];
				}
				return;
			}
			if (damagedOrder) {
				if (missingOrder) delete group.laneOrder;
				else group.laneOrder = null;
				return;
			}
			if (missingInventory) {
				delete group.lanes;
				if (damage === 'missing-lane-inventory-with-incomplete-order') group.laneOrder = [selected.laneId];
				if (damage === 'missing-lane-inventory-with-unavailable-competitor') {
					const competitor: (typeof raw.takeGroups)[number] = { ...raw.takeGroups[1]!, id: 'lost-competing-group',
						startSample: 128, endSample: 136, laneOrder: [selected.laneId],
						takes: [{ id: 'lost-competing-take', laneId: selected.laneId, sourceId: 'lost-media', startSample: 128, endSample: 136, sourceStartSample: 0 }],
						compRegions: [],
					};
					delete competitor.lanes;
					raw.takeGroups.push(competitor);
				}
				return;
			}
			if (damage === 'explicit-empty-lane-inventory') { group.lanes = []; return; }
			const take = group.takes[0]!;
			if (damage === 'explicit-invalid-lane-id') take.laneId = 'foreign-lane';
			else delete take.laneId;
			if (damage === 'wrong-lane-order') group.laneOrder = ['foreign-lane'];
			if (damage === 'invalid-audio-extent') take.sourceStartSample = 1;
			if (damage === 'competing-lane-after-media-loss') raw.takeGroups.push({ ...raw.takeGroups[1]!, id: 'lost-competing-group',
				startSample: 128, endSample: 136, laneOrder: [selected.laneId], lanes: [{ id: selected.laneId }],
				takes: [{ id: 'lost-competing-take', laneId: selected.laneId, sourceId: 'lost-media', startSample: 128, endSample: 136, sourceStartSample: 0 }],
				compRegions: [],
			});
		});
		const corruptSource = damage === 'bad-selected-body' ? selected.sourceId : losesOtherTake ? other.sourceId : null;
		if (corruptSource !== null) {
			const asset = saved.manifest.assets.find(({ sourceId }) => sourceId === corruptSource);
			assert.ok(asset && typeof asset.entry === 'string');
			const entries = unzipSync(new Uint8Array(await input.arrayBuffer()));
			const payload = entries[asset.entry];
			assert.ok(payload && payload.length > 4);
			payload[4] = payload[4]! ^ 1;
			input = new Blob([Uint8Array.from(zipSync(entries, { level: 0 }))], { type: input.type });
		}
		const recovered = await archive.importScapeProject(input, store, { recover: true });
		const reopened: unknown = await store.loadProject(recovered.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		const restoredOrder = missingOrder;
		const omittedUnusedTake = damage === 'invalid-unused-take-source';
		const keepsSelected = restoredOrder || omittedUnusedTake || damage === 'missing-lane-id'
			|| damage === 'missing-lane-inventory' || damage === 'unrelated-metadata';
		assert.deepEqual(reopened.tracks, project.tracks);
		assert.deepEqual(reopened.sequences, project.sequences);
		const survivingComp = { ...authored, takes: [selected], lanes: [{ id: selected.laneId }], laneOrder: [selected.laneId] };
		assert.deepEqual(reopened.takeGroups, restoredOrder || omittedUnusedTake ? [survivingComp, savedSibling]
			: keepsSelected ? project.takeGroups : [savedSibling]);
		assertPcmChannelsEqual(await readCustodyPcm(store, independent), [independentPcm], 'independent take PCM');
		if (corruptSource !== null) assert.equal(reopened.sources.some(source => source.id === corruptSource), false);
		const changes = (recovered.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(({ path }) => path.endsWith('.laneId') || path.endsWith('.lanes') || path.endsWith('.laneOrder')) ?? [];
		assert.deepEqual(changes.map(({ path, reasonCode }) => [path, reasonCode]), damage === 'missing-lane-id'
			? [['takeGroups[0].takes[0].laneId', 'data-reset']]
			: damage === 'missing-lane-inventory' ? [['takeGroups[0].lanes', 'data-reset']]
			: restoredOrder ? [[`takeGroups[${String(compSlot)}].laneOrder`, 'data-reset']] : []);
		if (omittedUnusedTake) {
			const changes = (recovered.recoveryChanges as readonly ProjectRecoveryChange[] | undefined) ?? [];
			assert.deepEqual(changes.filter(({ reasonCode }) => reasonCode === 'take-media-unavailable').map(({ path }) => path),
				['takeGroups[0].takes[1]']);
		}
		if (!keepsSelected) return;
		const expected = cycle.pcm.find(item => item.source.id === selected.sourceId);
		const savedSource = reopened.sources.find(source => source.id === selected.sourceId);
		assert.ok(expected && savedSource?.kind === 'audio');
		assertPcmChannelsEqual(await readCustodyPcm(store, savedSource), expected.channels.map(channel => Float32Array.from(channel)), 'selected original take');
		await controller.actions.project.open(reopened);
		await controller.actions.takeComp.flatten(authored.id);
		const flattened = clipboardProject(controller.project);
		assert.deepEqual(flattened.takeGroups, [savedSibling]);
		const clip = flattened.clips[0];
		assert.ok(clip?.kind === 'audio');
		assert.deepEqual([clip.timelineStartFrame, clip.durationFrames, clip.sourceStartFrame], [96, 8, 0]);
		const source = flattened.sources.find(candidate => candidate.id === clip.sourceId);
		assert.ok(source?.kind === 'audio');
		const [output] = await readCustodyPcm(store, source);
		assert.ok(output);
		const samples = output.map(sample => Math.abs(sample) <= Number.EPSILON ? 0 : sample);
		assertPcmSamplesEqual(samples, Float32Array.from(expected.channels[0]!), 'Flatten output from the recovered take');
	});
}

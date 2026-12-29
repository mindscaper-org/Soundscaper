/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { unzipSync, zipSync } from 'fflate';
import { createAudioClip, createAudioSource } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { packPlanarFloat32 } from '../src/common/editor/wavpack/pcm.js';
import { createDigest, hex } from '../src/common/media/bytes.ts';
import { createSoundscaperProject, validateSoundscaperProject, type SoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual, assertPcmSamplesEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody, independentlyHashPcm } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createCycleProducedTakeFixture, type CycleProducedPcm } from './helpers/cycle-produced-take-fixture.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

for (const damage of ['unrelated-metadata', 'absent-source-start', 'absent-both-source-starts', 'ambiguous-source-start', 'ambiguous-second-source-start', 'explicit-invalid-source-start',
	'duplicate-take-owner', 'corrupt-selected-body'] as const) {
	void test(`Recover Copy reopens a captured comp with exact take PCM after ${damage}`, async context => {
		const cycle = await createCycleProducedTakeFixture();
		context.after(async () => { await cycle.store.close(); });
		const { archive, store, controller } = await audioRenderCustody(context);
		const recorded = cycle.project.takeGroups[0];
		assert.ok(recorded);
		const [selected, other] = recorded.takes;
		assert.ok(selected && other);
		const authored = { ...recorded, compRegions: [{ id: 'authored-vocal', takeId: selected.id, startSample: 96, endSample: 104 }] };
		const sibling = { ...recorded, id: 'independent-group', startSample: 112, endSample: 120,
			laneOrder: ['independent-lane'], lanes: [{ id: 'independent-lane' }],
			takes: [{ ...other, id: 'independent-take', laneId: 'independent-lane', startSample: 112, endSample: 120 }],
			compRegions: [{ id: 'independent-selection', takeId: 'independent-take', startSample: 112, endSample: 120 }],
		};
		const { id, sampleRate, tracks, sequences, primarySequenceId } = cycle.project;
		const guideSamples = Float32Array.of(0.125, -0, -0.5, 0.375);
		const guides = damage === 'absent-both-source-starts' ? createFixtureArray(64, (position) =>
			createAudioSource({ id: `guide-${String(position)}`, sampleRate, frameCount: guideSamples.length, channelCount: 1,
				contentSha256: independentlyHashPcm([guideSamples]) })) : [];
		for (const guide of guides) {
			const writer = await cycle.store.beginSourceWrite(guide.storageKey, guide);
			await writer.write([guideSamples]);
			await writer.commit();
		}
		const sources = [...guides, ...cycle.pcm.map(pcm => ({ ...pcm.source, contentSha256: framedPcmDigest(pcm) }))];
		const project = createSoundscaperProject({ id, sampleRate, sources, tracks, sequences,
			primarySequenceId, takeGroups: [authored, sibling], projectBin: { clips: guides.map(source => createAudioClip({
				id: `${source.id}-clip`, sourceId: source.id, durationFrames: guideSamples.length,
			})) } });
		const saved = await archive.exportScapeProject(project, cycle.store);
		assert.ok(saved.blob);
		const edited = await rewriteScapeProjectDocument(saved.blob, (document: unknown) => {
			const raw = document as { metadata: Record<string, unknown>; takeGroups: {
				takes: Record<string, unknown>[]; compRegions: Record<string, unknown>[];
			}[] };
			if (damage === 'unrelated-metadata') { raw.metadata.year = 2026; return; }
			const group = raw.takeGroups[0]!;
			const take = group.takes[0]!;
			if (damage === 'explicit-invalid-source-start') take.sourceStartSample = -1;
			else delete take.sourceStartSample;
			if (damage === 'absent-both-source-starts' || damage === 'ambiguous-second-source-start') delete group.takes[1]!.sourceStartSample;
			if (damage === 'ambiguous-source-start') {
				take.endSample = 103;
				group.compRegions[0]!.endSample = 103;
			}
			if (damage === 'ambiguous-second-source-start') group.takes[1]!.endSample = 103;
			if (damage === 'duplicate-take-owner') group.takes[1]!.id = take.id;
		});
		let input = edited;
		if (damage === 'corrupt-selected-body') {
			const body = saved.manifest.assets.find(asset => asset.sourceId === selected.sourceId);
			assert.ok(body && 'entry' in body && typeof body.entry === 'string');
			const entries = unzipSync(new Uint8Array(await edited.arrayBuffer()));
			const payload = entries[body.entry];
			assert.ok(payload && payload.length > 4);
			payload[4] = payload[4]! ^ 0xff;
			input = new Blob([Uint8Array.from(zipSync(entries, { level: 0 }))], { type: edited.type });
		}
		const originalFind = Array.prototype.find;
		let takeSourceVisits = 0;
		if (guides.length) Array.prototype.find = new Proxy(originalFind, {
			apply(target, receiver: unknown, args: unknown[]) {
				const [predicate, thisArg] = args;
				if (Array.isArray(receiver) && receiver.length === sources.length && typeof predicate === 'function'
					&& new Error().stack?.includes('at restoreWholeSourceTakeStarts')) {
					return Reflect.apply(target, receiver, [(...values: unknown[]) => {
						takeSourceVisits += 1;
						return Reflect.apply(predicate, thisArg, values);
					}]) as unknown;
				}
				return Reflect.apply(target, receiver, args) as unknown;
			},
		});
		const result = await archive.importScapeProject(input, store, { recover: true }).finally(() => {
			Array.prototype.find = originalFind;
		});
		const reopened: unknown = await store.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		const restoredSlots = damage === 'absent-both-source-starts' ? [0, 1] : damage === 'absent-source-start' ? [0] : [];
		const keepsSelected = restoredSlots.length > 0 || damage === 'unrelated-metadata';
		assert.deepEqual(reopened.takeGroups, keepsSelected ? project.takeGroups
			: damage === 'corrupt-selected-body' ? [{ ...authored, laneOrder: [other.laneId],
				lanes: [{ id: other.laneId }], takes: [other], compRegions: [] }, sibling] : [sibling]);
		for (const { source, channels } of cycle.pcm) {
			const actual: SoundscaperProject['sources'][number] | undefined = reopened.sources.find(candidate => candidate.id === source.id);
			if (!keepsSelected && source.id === selected.sourceId) { assert.equal(actual, undefined); continue; }
			assert.ok(actual?.kind === 'audio');
			assertPcmChannelsEqual(await readCustodyPcm(store, actual), channels.map(channel => Float32Array.from(channel)), source.id);
		}
		const changes = result.recoveryChanges as readonly ProjectRecoveryChange[] | undefined;
		assert.deepEqual(changes?.filter(({ path }) => path.endsWith('.sourceStartSample')).map(({ path, reasonCode }) => [path, reasonCode]),
			restoredSlots.map(slot => [`takeGroups[0].takes[${String(slot)}].sourceStartSample`, 'data-reset']));
		if (!keepsSelected) return;
		await controller.actions.project.open(reopened);
		await controller.actions.takeComp.flatten(authored.id);
		const flattened = clipboardProject(controller.project);
		assert.deepEqual(flattened.takeGroups, [sibling]);
		const clip = flattened.clips[0];
		assert.ok(clip?.kind === 'audio');
		assert.deepEqual([clip.timelineStartFrame, clip.durationFrames, clip.sourceStartFrame], [96, 8, 0]);
		const source = flattened.sources.find(candidate => candidate.id === clip.sourceId);
		assert.ok(source?.kind === 'audio');
		const [output] = await readCustodyPcm(store, source);
		const expected = cycle.pcm.find(item => item.source.id === selected.sourceId)?.channels[0];
		assert.ok(output && expected);
		const samples = output.map(sample => Math.abs(sample) <= Number.EPSILON ? 0 : sample);
		assertPcmSamplesEqual(samples, Float32Array.from(expected), 'Flatten output from the recovered take');
		if (guides.length) {
			const first = reopened.sources.find(source => source.id === guides[0]?.id);
			assert.ok(first?.kind === 'audio');
			assertPcmChannelsEqual(await readCustodyPcm(store, first), [guideSamples], 'independent guide PCM');
			context.diagnostic(`${String(takeSourceVisits)} repeated source visits while restoring whole-source take starts`);
			assert.equal(takeSourceVisits, 0);
		}
	});
}

function framedPcmDigest({ source, channels }: CycleProducedPcm): string {
	const digest = createDigest();
	const header = new Uint8Array(4);
	new DataView(header.buffer).setUint32(0, source.frameCount, true);
	digest.update(header);
	digest.update(new Uint8Array(packPlanarFloat32(channels.map(channel => Float32Array.from(channel)))));
	return hex(digest.digest());
}

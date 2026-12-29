/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody, independentlyHashPcm } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { rewriteScapeManifest, rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const sampleRate = 48_000;

for (const damage of ['omitted', 'overlapping-takes', 'partial-cover', 'unavailable-competitor',
	'explicit-foreign-take', 'invalid-source-window', 'occupied-group'] as const) {
	void test(`A real Recover Copy restores a comp region from its unique saved take after ${damage}`, async context => {
		const { archive, controller, store } = await audioRenderCustody(context);
		const donor = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await donor.close(); });
		const media = await Promise.all(['lead', 'pickup', 'guide'].map(async (id, index) => {
			const pcm = createFixtureSamples(16, (frame) => frame === 0 ? -0 : (index + 1) * (frame - 10) / 32);
			const source = createAudioSource({ id, sampleRate, frameCount: pcm.length, channelCount: 1,
				contentSha256: independentlyHashPcm([pcm]) });
			const writer = await donor.beginSourceWrite(source.storageKey, source);
			await writer.write([pcm]);
			await writer.commit();
			return { source, pcm };
		}));
		const [lead, pickup, guide] = media;
		assert.ok(lead && pickup && guide);
		const track = createAudioTrack({ id: 'performance' });
		const sequenceId = 'running-order';
		const group = { id: 'programme', sequenceId, trackId: track.id, startSample: 96, endSample: 104,
			laneOrder: ['lead-lane', 'pickup-lane'], lanes: [{ id: 'lead-lane' }, { id: 'pickup-lane' }],
			takes: [
				{ id: 'take-lead', laneId: 'lead-lane', sourceId: lead.source.id, startSample: 96, endSample: 101, sourceStartSample: 1 },
				{ id: 'take-pickup', laneId: 'pickup-lane', sourceId: pickup.source.id,
					startSample: damage === 'overlapping-takes' || damage === 'unavailable-competitor' ? 96 : 100,
					endSample: 104, sourceStartSample: 2 },
			],
			compRegions: [
				{ id: 'opening', takeId: 'take-lead', startSample: 96, endSample: 100 },
				{ id: 'closing', takeId: 'take-pickup', startSample: 100, endSample: 104 },
			],
		};
		const alternate = { id: 'unaffected-group', sequenceId, trackId: track.id, startSample: 112, endSample: 120,
			laneOrder: ['guide-lane'], lanes: [{ id: 'guide-lane' }],
			takes: [{ id: 'guide-take', laneId: 'guide-lane', sourceId: guide.source.id,
				startSample: 112, endSample: 120, sourceStartSample: 0 }],
			compRegions: [{ id: 'guide-region', takeId: 'guide-take', startSample: 112, endSample: 120 }],
		};
		const competing = { id: 'competing-group', sequenceId, trackId: track.id, startSample: 100, endSample: 108,
			laneOrder: ['competing-lane'], lanes: [{ id: 'competing-lane' }],
			takes: [{ id: 'competing-take', laneId: 'competing-lane', sourceId: guide.source.id,
				startSample: 100, endSample: 108, sourceStartSample: 0 }],
			compRegions: [{ id: 'competing-region', takeId: 'competing-take', startSample: 100, endSample: 108 }],
		};
		const project = createSoundscaperProject({ id: 'comp-region-take-recovery', sampleRate,
			tracks: [track], sources: media.map(({ source }) => source), primarySequenceId: sequenceId,
			sequences: [{ id: sequenceId, trackIds: [track.id] }], takeGroups: [group, alternate] });
		const saved = await archive.exportScapeProject(project, donor);
		assert.ok(saved.blob);
		const edited = await rewriteScapeProjectDocument(saved.blob, (document: unknown) => {
			const raw = document as { takeGroups: Record<string, unknown>[] };
			const programme = raw.takeGroups[0] as { compRegions: Record<string, unknown>[]; takes: Record<string, unknown>[] };
			if (damage === 'explicit-foreign-take') programme.compRegions[0]!.takeId = 'other-take';
			else delete programme.compRegions[0]!.takeId;
			if (damage === 'partial-cover') programme.takes[0]!.endSample = 98;
			if (damage === 'invalid-source-window') programme.takes[0]!.sourceStartSample = 16;
			if (damage === 'occupied-group') raw.takeGroups.splice(1, 0, competing);
		});
		const damaged = damage === 'unavailable-competitor' ? await rewriteScapeManifest(edited, (manifest: unknown) => {
			const { assets } = manifest as { assets: { sourceId: string; sha256: string }[] };
			const descriptor = assets.find(({ sourceId }) => sourceId === pickup.source.id);
			assert.ok(descriptor);
			descriptor.sha256 = 'f'.repeat(64);
		}) : edited;
		const result: unknown = await controller.actions.project.openScapeFile(new File([damaged], 'Programme.sscape'), ({ kind }) => {
			assert.equal(kind, 'recovery');
			return 'copy';
		}, { recoverOnly: true });
		assert.ok(result && typeof result === 'object' && 'recoveryChanges' in result);
		const changes = result.recoveryChanges;
		assert.ok(Array.isArray(changes));
		const restored = clipboardProject(controller.project);
		assert.notEqual(restored.id, project.id);
		assert.deepEqual(clipboardProject(await store.loadProject(restored.id)), restored);
		assert.deepEqual(restored.takeGroups, damage === 'omitted' ? project.takeGroups
			: damage === 'occupied-group' ? [competing, alternate] : [alternate]);
		assert.deepEqual(await readCustodyPcm(store, guide.source), [guide.pcm]);
		assert.deepEqual((changes as readonly ProjectRecoveryChange[]).filter(({ path }) => path.endsWith('.takeId'))
			.map(({ path, reasonCode }) => [path, reasonCode]), damage === 'omitted' ? [['takeGroups[0].compRegions[0].takeId', 'data-reset']] : []);
		if (damage !== 'omitted') return;
		assert.deepEqual(await readCustodyPcm(store, lead.source), [lead.pcm]);
		assert.deepEqual(await readCustodyPcm(store, pickup.source), [pickup.pcm]);
		await controller.actions.takeComp.flatten(group.id);
		const flattened = clipboardProject(controller.project);
		assert.deepEqual(flattened.takeGroups, [alternate]);
		const clip = flattened.clips[0];
		assert.ok(clip?.kind === 'audio');
		assert.deepEqual([clip.timelineStartFrame, clip.durationFrames, clip.sourceStartFrame], [96, 8, 0]);
		const source = flattened.sources.find(candidate => candidate.id === clip.sourceId);
		assert.ok(source?.kind === 'audio');
		assert.deepEqual(await readCustodyPcm(store, source), [Float32Array.of(...lead.pcm.subarray(1, 5), ...pickup.pcm.subarray(2, 6))]);
	});
}

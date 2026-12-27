/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { projectTakeCompDocumentGroupToCore } from '../src/common/editor/take-comp-document-v17.ts';
import { planTakeCompFlatten } from '../src/common/editor/take-comp-domain.ts';
import { readTrackPlaylists } from '../src/common/editor/track-playlist-records.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { repairSoundscaperProject } from '../src/soundscaper/editor-project-recovery-repair.ts';
import { createSoundscaperProject, validateSoundscaperProject, type SoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { deferred } from './helpers/async-test-control.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody, independentlyHashPcm } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createCycleProducedTakeFixture } from './helpers/cycle-produced-take-fixture.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';

for (const missing of [0, 1]) {
	void test(`recovery retains a healthy dormant take when take ${String(missing + 1)} is missing`, async context => {
		const cycle = await createCycleProducedTakeFixture();
		context.after(async () => { await cycle.store.close(); });
		const saved = cycle.project;
		const sources = cycle.pcm.map(({ source, channels }) => ({ ...source,
			contentSha256: independentlyHashPcm(channels.map(channel => Float32Array.from(channel)), source.chunkFrames) }));
		const project = createSoundscaperProject({ id: saved.id, sampleRate: saved.sampleRate, sources,
			tracks: saved.tracks, sequences: saved.sequences, primarySequenceId: saved.primarySequenceId, takeGroups: saved.takeGroups });
		const group = project.takeGroups[0];
		assert.ok(group);
		const missingTake = group.takes[missing];
		assert.ok(missingTake);
		const healthy = group.takes.filter(take => take.id !== missingTake.id);
		const arranged = applySoundscaperProjectCommand(project, { type: 'track/playlist-create', trackId: group.trackId,
			mode: 'empty', id: 'working', name: 'Working edit', originalId: 'original', originalName: 'Original takes' });
		const repaired = repairSoundscaperProject(arranged, new Set(healthy.map(take => take.sourceId)));
		const collection = readTrackPlaylists(repaired.project)[0];
		assert.ok(collection);
		assert.equal(collection.activeId, 'working');
		assert.deepEqual(collection.playlists.map(playlist => playlist.id), ['original', 'working']);
		assert.deepEqual(repaired.project.takeGroups, []);
		const recalled = applySoundscaperProjectCommand(repaired.project, { type: 'track/playlist-activate', trackId: group.trackId, id: 'original' });
		assert.deepEqual(recalled.takeGroups[0]?.takes, healthy);
		assert.deepEqual(recalled.takeGroups[0]?.laneOrder, group.laneOrder.filter(id => id !== missingTake.laneId));
		assert.deepEqual(recalled.takeGroups[0]?.compRegions, group.compRegions.filter(region => region.takeId !== missingTake.id));
		assert.ok(repaired.changes.some(change => change.path === `metadata.trackPlaylists[0].playlists[0].state.takeGroups[0].takes[${String(missing)}]`
			&& change.reasonCode === 'take-media-unavailable'));
	});
}

for (const damage of ['intact', 'missing-pcm', 'omitted-order', 'empty-order', 'conflicting-lanes',
	'omitted-inventory', 'empty-inventory', 'omitted-inventory-with-competing-group'] as const) {
	void test(`Dormant playlist recall and Flatten use the saved comp after ${damage}`, { timeout: 15_000 }, async context => {
		const cycle = await createCycleProducedTakeFixture();
		context.after(async () => { await cycle.store.close(); });
		const { archive, store, controller } = await audioRenderCustody(context);
		const saved = cycle.project;
		const originalGroup = saved.takeGroups[0];
		const selected = originalGroup?.takes[0];
		const other = originalGroup?.takes[1];
		assert.ok(originalGroup && selected && other);
		const authored = { ...originalGroup, compRegions: [{ id: 'authored-selection', takeId: selected.id, startSample: 96, endSample: 104 }] };
		const project = createSoundscaperProject({ id: saved.id, sampleRate: saved.sampleRate, sources: saved.sources,
			tracks: saved.tracks, sequences: saved.sequences, primarySequenceId: saved.primarySequenceId, takeGroups: [authored] });
		const arranged = applySoundscaperProjectCommand(project, { type: 'track/playlist-create', trackId: authored.trackId,
			mode: 'empty', id: 'working', name: 'Working edit', originalId: 'original', originalName: 'Original takes' });
		const exported = await archive.exportScapeProject(arranged, cycle.store);
		assert.ok(exported.blob);
		const input = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { metadata: { trackPlaylists: { playlists: { state: {
				takeGroups: (Record<string, unknown> & { lanes?: unknown[] })[];
			} }[] }[] } };
			const groups = raw.metadata.trackPlaylists[0]!.playlists[0]!.state.takeGroups;
			const group = groups[0]!;
			if (damage === 'empty-order') group.laneOrder = [];
			if (damage === 'omitted-order' || damage === 'conflicting-lanes') delete group.laneOrder;
			if (damage === 'conflicting-lanes') group.lanes?.reverse();
			if (damage === 'empty-inventory') group.lanes = [];
			if (damage === 'omitted-inventory' || damage === 'omitted-inventory-with-competing-group') {
				delete group.lanes;
			}
			if (damage === 'omitted-inventory-with-competing-group') {
				const competing = { ...group, id: 'competing-group', startSample: 112, endSample: 120,
					laneOrder: [selected.laneId], compRegions: [],
					takes: [{ ...other, id: 'competing-take', sourceId: 'unavailable-source', laneId: selected.laneId,
						startSample: 112, endSample: 120 }],
				};
				groups.push(competing);
			}
		});
		const intact = damage === 'intact' || damage === 'missing-pcm';
		const copy = await archive.importScapeProject(input, store, { recover: !intact });
		const reopened: unknown = await store.loadProject(copy.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.equal(readTrackPlaylists(reopened)[0]?.activeId, 'working');
		assert.deepEqual(reopened.takeGroups, []);
		const original = readTrackPlaylists(reopened)[0]?.playlists.find(({ id }) => id === 'original');
		const changes = (copy.recoveryChanges as readonly ProjectRecoveryChange[] | undefined) ?? [];
		const laneChanges = changes.filter(({ path }) => path.endsWith('.laneOrder') || path.endsWith('.lanes'))
			.map(({ path, reasonCode }) => [path, reasonCode]);
		const field = damage === 'omitted-order' ? 'laneOrder' : damage === 'omitted-inventory' ? 'lanes' : null;
		if (!field && !intact) {
			assert.equal(original, undefined);
			assert.deepEqual(laneChanges, []);
			return;
		}
		assert.deepEqual(original?.state?.takeGroups, [authored]);
		assert.deepEqual(laneChanges, field ? [[`metadata.trackPlaylists[0].playlists[0].state.takeGroups[0].${field}`, 'data-reset']] : []);
		for (const { source, channels } of cycle.pcm) {
			const imported: SoundscaperProject['sources'][number] | undefined = reopened.sources.find(candidate => candidate.id === source.id);
			assert.ok(imported?.kind === 'audio');
			assertPcmChannelsEqual(await readCustodyPcm(store, imported), channels.map(channel => Float32Array.from(channel)), 'recalled take PCM');
		}
		await controller.actions.project.open(reopened);
		const selectedSource = reopened.sources.find(source => source.id === selected.sourceId);
		assert.ok(selectedSource?.kind === 'audio');
		const playbackRead = deferred<void>();
		const playbackEntered = deferred<void>();
		const getSourceMetadata = store.getSourceMetadata.bind(store);
		let playbackWaiting = false;
		const metadata = context.mock.method(store, 'getSourceMetadata', async (storageKey: string) => {
			if (storageKey === selectedSource.storageKey && !playbackWaiting) {
				playbackWaiting = true;
				playbackEntered.resolve();
				await playbackRead.promise;
			}
			return damage === 'missing-pcm' && storageKey === selectedSource.storageKey ? null : await getSourceMetadata(storageKey);
		});
		try {
			await controller.actions.trackPlaylists.activate(authored.trackId, 'original');
			const recalled = clipboardProject(controller.project).takeGroups[0];
			assert.deepEqual(recalled, authored);
			assert.ok(recalled);
			const plan = planTakeCompFlatten(projectTakeCompDocumentGroupToCore(recalled), { operationId: 'flatten', outputId: 'recalled-comp' });
			assert.deepEqual(plan.segments.map(segment => [segment.kind, segment.startSample, segment.endSample]), [['take', 96, 104]]);
			await playbackEntered.promise;
			if (damage === 'missing-pcm') {
				await assert.rejects(async () => { await controller.actions.takeComp.flatten(authored.id); }, /audio source .*unavailable/iu);
				const unchanged = clipboardProject(controller.project);
				assert.deepEqual(unchanged.takeGroups, [authored]);
				assert.deepEqual(unchanged.clips, []);
				assert.deepEqual(unchanged.sources, reopened.sources);
				return;
			}
			await controller.actions.takeComp.flatten(authored.id);
		} finally {
			playbackRead.resolve();
			metadata.mock.restore();
		}
		const flattened = clipboardProject(controller.project);
		assert.deepEqual(flattened.takeGroups, []);
		const output = flattened.sources.find(source => source.id === flattened.clips[0]?.sourceId);
		const expected = cycle.pcm.find(pcm => pcm.source.id === selected.sourceId);
		assert.ok(output?.kind === 'audio' && expected);
		const channels = (await readCustodyPcm(store, output)).map(channel => channel.map(sample => Math.abs(sample) <= Number.EPSILON ? 0 : sample));
		assertPcmChannelsEqual(channels, expected.channels.map(channel => Float32Array.from(channel)), 'flattened take PCM');
	});
}

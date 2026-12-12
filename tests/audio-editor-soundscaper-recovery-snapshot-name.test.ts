/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { readSessionSnapshots, SESSION_SNAPSHOT_NAME_LIMIT } from '../src/common/editor/session-snapshots.ts';
import { applySoundscaperProjectCommand as apply } from '../src/soundscaper/editor-project-commands.ts';
import { readSoundscaperRecoveryAvailableMediaSources } from '../src/soundscaper/editor-project-recovery-media.ts';
import { createSoundscaperProjectRecoveryActions } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';

const NOW = '2026-12-11T12:00:00.000Z';

for (const damage of ['unrelated-track', 'snapshot-name', 'long-id', 'invalid-state', 'duplicate-id'] as const) {
	void test(`session snapshot recovery with ${damage} keeps exactly the supported editing state`, async context => {
		const store = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await store.close(); });
		const previous = createAudioSource({ id: 'previous-take', frameCount: 4, sampleRate: 48_000, channelCount: 1 });
		const live = createAudioSource({ id: 'live-take', frameCount: 4, sampleRate: 48_000, channelCount: 1 });
		const previousPcm = Float32Array.of(0.25, 0.375, 0, 0);
		for (const [source, pcm] of [[previous, previousPcm], [live, Float32Array.of(0.75, 0.5, 0, 0)]] as const) {
			const writer = await store.beginSourceWrite(source.storageKey, source);
			await writer.write([pcm]);
			await writer.commit();
		}
		const clip = createAudioClip({ id: 'voice-clip', sourceId: previous.id, durationFrames: 4 });
		const track = createAudioTrack({ id: 'voice', clipIds: [clip.id] });
		const base = createSoundscaperProject({ id: 'snapshot-name-recovery', now: NOW, sources: [previous], clips: [clip], tracks: [track] });
		const previousId = damage === 'long-id' ? `prior-${'x'.repeat(180)}` : 'previous';
		const original = apply(base, { type: 'batch', commands: [
			{ type: 'project/snapshot-create', id: previousId, name: 'Previous take', createdAt: NOW },
			{ type: 'source/add', source: live },
			{ type: 'clip/replace-source', clipId: clip.id, sourceId: live.id },
			{ type: 'project/snapshot-create', id: 'current', name: 'Current take', createdAt: NOW },
		] });
		assert.equal(original.clips[0]?.sourceId, live.id);
		const snapshots = readSessionSnapshots(original);
		assert.deepEqual(snapshots.map(({ id, sourceIds }) => [id, sourceIds]), [[previousId, [previous.id]], ['current', [live.id]]]);
		const [earlier, current] = snapshots;
		assert.ok(earlier && current);
		const priorState = damage === 'invalid-state' ? { ...earlier.state, clips: [{ ...clip, durationFrames: -1 }] } : earlier.state;
		const competing = { ...current, id: previousId, name: 'Competing take' };
		const damagedSnapshots = [{ ...earlier, state: priorState, name: null }, current];
		const damaged = damage === 'unrelated-track' ? { ...original, tracks: original.tracks.map(track => ({ ...track, gain: -999 })) }
			: { ...original, metadata: { ...original.metadata,
				sessionSnapshots: damage === 'duplicate-id' ? [...damagedSnapshots, competing] : damagedSnapshots,
			} };
		await store.saveProject(original);
		assert.throws(() => validateSoundscaperProject(damaged));
		store.memory.projects.set(original.id, damaged);
		assert.deepEqual(await readSoundscaperRecoveryAvailableMediaSources(store, damaged), new Set([previous.id, live.id]));
		const recovery = createSoundscaperProjectRecoveryActions(store);
		const inspection = await recovery.inspect(original.id);
		assert.equal(inspection.candidates[0]?.status, 'repairable');
		const recovered = await recovery.recover(inspection, 0);
		const reopened = await store.loadProject(recovered.project.id);
		assert.ok(reopened && validateSoundscaperProject(reopened));
		assert.deepEqual(store.memory.projects.get(original.id), damaged);
		assert.equal(reopened.clips[0]?.sourceId, live.id);
		const nameRepairs = recovered.changes.filter(change => change.path.startsWith('metadata.sessionSnapshots') && change.path.endsWith('.name'));
		if (damage === 'invalid-state' || damage === 'duplicate-id') {
			assert.deepEqual(readSessionSnapshots(reopened), damage === 'duplicate-id' ? [current, competing] : [current]);
			assert.deepEqual(reopened.sources, [live]);
			assert.deepEqual(nameRepairs, []);
			return;
		}
		const restored = apply(reopened, { type: 'project/snapshot-restore', id: previousId });
		assert.deepEqual(restored.clips, [clip]);
		assert.deepEqual(readSessionSnapshots(reopened), damage === 'unrelated-track' ? snapshots
			: [{ ...earlier, name: previousId.slice(0, SESSION_SNAPSHOT_NAME_LIMIT) }, current]);
		const samples: number[] = [];
		for await (const chunk of store.readSourceChunks(previous.storageKey)) samples.push(...chunk.channels[0]!);
		assert.deepEqual(samples, [...previousPcm]);
		assert.deepEqual(nameRepairs.map(({ path, reasonCode }) => [path, reasonCode]), damage === 'unrelated-track'
			? [] : [['metadata.sessionSnapshots[0].name', 'data-reset']]);
	});
}

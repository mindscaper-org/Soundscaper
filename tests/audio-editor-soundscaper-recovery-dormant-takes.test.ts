/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { readTrackPlaylists } from '../src/common/editor/track-playlist-records.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { repairSoundscaperProject } from '../src/soundscaper/editor-project-recovery-repair.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createCycleProducedTakeFixture } from './helpers/cycle-produced-take-fixture.ts';

for (const missing of [0, 1]) {
	void test(`recovery retains a healthy dormant take when take ${String(missing + 1)} is missing`, async context => {
		const cycle = await createCycleProducedTakeFixture();
		context.after(async () => { await cycle.store.close(); });
		const saved = cycle.project;
		const project = createSoundscaperProject({ id: saved.id, sampleRate: saved.sampleRate, sources: saved.sources,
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

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { readSoundscaperRecoveryAvailableMediaSources } from '../src/soundscaper/editor-project-recovery-media.ts';
import { repairSoundscaperProject } from '../src/soundscaper/editor-project-recovery-repair.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

void test('recovery reports damaged sources and clips by their original document positions', async context => {
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
	const unavailable = createAudioSource({ id: 'missing-pcm', frameCount: 8, channelCount: 1 });
	const malformed = createAudioSource({ id: 'invalid-format-tag', frameCount: 8, channelCount: 1 });
	const retained = createAudioSource({ id: 'available-pcm', frameCount: 8, channelCount: 1 });
	for (const source of [malformed, retained]) {
		const writer = await store.beginSourceWrite(source.storageKey, source);
		await writer.write([Float32Array.of(0, 0.125, 0.25, 0.5, 0, -0.5, -0.25, -0.125)]);
		await writer.commit();
	}
	const clips = inventory('timeline');
	const binClips = inventory('bin');
	const track = createAudioTrack({ id: 'voice', clipIds: clips.map(clip => clip.id) });
	const original = createSoundscaperProject({ id: 'repair-original-indices', sources: [unavailable, malformed, retained],
		clips, tracks: [track], projectBin: { clips: binClips } });
	const damaged = { ...original,
		sources: original.sources.map((source, index) => index === 1 ? { ...source, mimeType: '' } : source),
		clips: original.clips.map((clip, index) => index === 1 ? { ...clip, durationFrames: -1 } : clip),
		projectBin: { clips: original.projectBin.clips.map((clip, index) => index === 1 ? { ...clip, durationFrames: -1 } : clip) },
	};
	const available = await readSoundscaperRecoveryAvailableMediaSources(store, damaged);
	assert.deepEqual(available, new Set([malformed.id, retained.id]));
	const repaired = repairSoundscaperProject(damaged, available);
	assert.deepEqual(repaired.project.sources, [original.sources[2]]);
	assert.deepEqual(repaired.project.clips, [original.clips[2]]);
	assert.deepEqual(repaired.project.projectBin.clips, [original.projectBin.clips[2]]);
	const pathsFor = (reasonCode: string) => repaired.changes.filter(change => change.reasonCode === reasonCode)
		.map(change => change.path);
	assert.deepEqual(pathsFor('media-unavailable'), ['sources[0]']);
	assert.deepEqual(pathsFor('clip-media-unavailable'), ['clips[0]']);
	assert.deepEqual(pathsFor('bin-media-unavailable'), ['projectBin.clips[0]']);
	assert.deepEqual(pathsFor('data-reset').filter(path => /^(?:sources|clips|projectBin\.clips)\[/u.test(path)),
		['sources[1]', 'clips[1]', 'projectBin.clips[1]']);

	function inventory(prefix: string) {
		return [unavailable, retained, retained].map((source, index) => createAudioClip({
			id: `${prefix}-${String(index)}`, sourceId: source.id, durationFrames: 2, timelineStartFrame: index * 2,
		}));
	}
});

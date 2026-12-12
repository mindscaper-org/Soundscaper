/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { repairSoundscaperProject } from '../src/soundscaper/editor-project-recovery-repair.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';

void test('recovery cannot move a clip with contradictory track owners into either track', () => {
	const source = createAudioSource({ id: 'reed', frameCount: 2, sampleRate: 48_000, channelCount: 1 });
	const contested = createAudioClip({ id: 'contested', sourceId: source.id, durationFrames: 2 });
	const clear = createAudioClip({ id: 'clear', sourceId: source.id, durationFrames: 2, timelineStartFrame: 2 });
	const project = createSoundscaperProject({ id: 'contradictory-clip-owners', sources: [source], clips: [contested, clear], tracks: [
		createAudioTrack({ id: 'voice', clipIds: [contested.id] }), createAudioTrack({ id: 'music', clipIds: [clear.id] }),
	] });
	const damaged = { ...project, tracks: project.tracks.map(track => track.id === 'music' ? { ...track, clipIds: [contested.id, clear.id] } : track) };
	const repaired = repairSoundscaperProject(damaged, new Set([source.id]));
	assert.ok(validateSoundscaperProject(repaired.project));
	assert.deepEqual(repaired.project.sources, project.sources);
	assert.deepEqual(repaired.project.clips, [clear]);
	assert.deepEqual(repaired.project.tracks.map(track => [track.id, track.clipIds]), [['voice', []], ['music', [clear.id]]]);
	assert.ok(repaired.changes.some(change => change.path === 'clips[0]' && /owning track is ambiguous/u.test(change.reason)));
});

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { repairSoundscaperProject } from '../src/soundscaper/editor-project-recovery-repair.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

void test('recovery clears invalid spectral bounds while preserving the usable time and clip selection', () => {
	const source = createAudioSource({ id: 'preview-source', frameCount: 48_000, channelCount: 1, sampleRate: 48_000 });
	const clip = createAudioClip({ id: 'audible', sourceId: source.id, durationFrames: 48_000 });
	const track = createAudioTrack({ id: 'source-track', clipIds: [clip.id] });
	const project = createSoundscaperProject({ id: 'recover-spectral-selection', tracks: [track], sources: [source], clips: [clip],
		selection: { startFrame: 256, endFrame: 4_096, trackIds: [track.id], clipIds: [clip.id],
			frequencyRange: { minimumFrequency: 100, maximumFrequency: 800 } } });
	const available = new Set([source.id]);
	const damaged = { ...project, selection: { ...project.selection, frequencyRange: { minimumFrequency: -1, maximumFrequency: 800 } } };
	const repaired = repairSoundscaperProject(damaged, available);
	assert.deepEqual(repaired.project.selection, { ...project.selection, frequencyRange: null });
	assert.deepEqual(repaired.project.clips, project.clips);
	assert.ok(repaired.changes.some(change => change.path === 'selection.frequencyRange'));
	assert.equal(damaged.selection.frequencyRange.minimumFrequency, -1);

	const unrelatedDamage = repairSoundscaperProject({ ...project, metadata: { damaged: true } }, available);
	assert.deepEqual(unrelatedDamage.project.selection, project.selection);
});

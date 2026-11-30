/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createBusNoiseProfileRenderProject } from '../src/common/editor/controller/effects/internal/bus-noise-profile-render-project.ts';
import { createMasterNoiseProfileRenderProject } from '../src/common/editor/controller/effects/internal/master-noise-profile-render-project.ts';
import { createTrackNoiseProfileRenderProject } from '../src/common/editor/controller/effects/internal/track-noise-profile-render-project.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { readTracktionLiveEdit, tracktionLiveRackChange } from '../src/soundscaper/tracktion-editor-edit.ts';

function noiseProfileProject(sensitivity: number, sampleRate = 44_100, changedPower = .03125) {
	const meanPowers = Array.from({ length: 1_025 }, (_, index) => index === 16 ? changedPower : index / 65_536);
	return createSoundscaperProject({
		sampleRate: 48_000,
		sources: [{ id: 'source', channelCount: 1, frameCount: 48_000, storageKey: 'noise-audio' }],
		tracks: [{ id: 'track', type: 'audio', clipIds: ['clip'], effects: [{
			id: 'noise-reduction', type: 'audacity-noise-reduction', enabled: true,
			params: { frequencySmoothingBands: 3, reductionDb: 21, sensitivity, output: 'residue' },
			context: { noiseProfile: { type: 'audacity-noise-profile', version: 1, sampleRate,
				windowType: 'hann-hann', windowSize: 2_048, stepsPerWindow: 4, meanPowers } },
		}] }],
		clips: [{ id: 'clip', sourceId: 'source', timelineStartFrame: 0, sourceDurationFrames: 48_000, durationFrames: 48_000 }],
	});
}

test('projects a saved Noise Reduction profile and edits its controls without replacing the Tracktion Edit', () => {
	const original = readTracktionLiveEdit(noiseProfileProject(6));
	const editedProject = noiseProfileProject(11);
	const edited = readTracktionLiveEdit(editedProject);
	assert.ok(original && edited);
	assert.match(original.liveEdit.xml, /type="soundscaperNoiseReduction"/u);
	const command = tracktionLiveRackChange(original.liveEdit, edited.liveEdit, edited.project);
	assert.ok(command?.kind === 'setRackEffectSettings');
	assert.equal(command.effectType, 'audacity-noise-reduction');
	assert.equal(command.settings.sensitivity, 11);
	assert.equal(command.settings.reductionDb, 21);
	for (const replacement of [noiseProfileProject(11, 48_000), noiseProfileProject(11, 44_100, .0625)]) {
		const next = readTracktionLiveEdit(replacement);
		assert.ok(next);
		assert.equal(tracktionLiveRackChange(original.liveEdit, next.liveEdit, next.project), null);
	}
});

test('admits Master and bus noise-profile renders after removing their only rack effect', () => {
	const base = noiseProfileProject(6);
	const track = base.tracks[0];
	assert.ok(track?.type === 'audio');
	const effect = track.effects[0]!;
	const neutral = createSoundscaperProject({ ...base, tracks: base.tracks.map(track => ({ ...track, effects: [] })) });
	const master = createSoundscaperProject({ ...neutral, master: { ...neutral.master, effects: [effect] } });
	assert.ok(readTracktionLiveEdit(createMasterNoiseProfileRenderProject({ ...master, master: { ...master.master, effects: [] } })));

	const withBus = applySoundscaperProjectCommand(neutral, { type: 'mixer/bus-add', busType: 'group', bus: { id: 'capture', name: 'Capture' } });
	const draft = createSoundscaperProject({ ...withBus, mixer: { ...withBus.mixer,
		groups: withBus.mixer.groups.map(group => ({ ...group, effects: [effect] })) } });
	assert.ok(readTracktionLiveEdit(createBusNoiseProfileRenderProject(draft, effect, 'group', 'capture')));
});

test('admits the track prefix after clearing references to tracks outside its capture', () => {
	const base = noiseProfileProject(6);
	const project = createSoundscaperProject({ ...base, tracks: [...base.tracks, { id: 'other', type: 'audio', clipIds: [] }],
		mixer: undefined, sequences: [{ id: 'main', trackIds: ['track', 'other'] }], primarySequenceId: 'main',
		selection: { ...base.selection, startFrame: 0, endFrame: 48_000, trackIds: ['track', 'other'] },
		view: { ...base.view, selectedTrackIds: ['other'] } });
	assert.ok(readTracktionLiveEdit(createTrackNoiseProfileRenderProject(project, 'track', [])));
});

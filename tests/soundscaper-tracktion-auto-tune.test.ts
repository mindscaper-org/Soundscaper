/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createTrackNoiseProfileRenderProject } from '../src/common/editor/controller/effects/internal/track-noise-profile-render-project.ts';
import { createMidiClip, createMidiTrack } from '../src/common/editor/midi-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readTracktionLiveEdit, tracktionLiveRackChange } from '../src/soundscaper/tracktion-editor-edit.ts';

function pitchCorrectionProject(amount: number, scale: string = 'major') {
	return createSoundscaperProject({
		sampleRate: 48_000,
		sources: [{ id: 'source', channelCount: 1, frameCount: 48_000, storageKey: 'pitch-audio' }],
		tracks: [{ id: 'track', type: 'audio', clipIds: ['clip'], effects: [{
			id: 'pitch-correction', type: 'auto-tune', enabled: true, params: { amount, key: 'a', scale, retune: 33, mix: 75 },
		}] }],
		clips: [{ id: 'clip', sourceId: 'source', timelineStartFrame: 0, sourceDurationFrames: 48_000, durationFrames: 48_000 }],
	});
}

test('sends Automatic pitch correction controls to the running Tracktion Edit', () => {
	const original = readTracktionLiveEdit(pitchCorrectionProject(100));
	const edited = readTracktionLiveEdit(pitchCorrectionProject(63, 'minor'));
	assert.ok(original && edited);
	assert.match(original.liveEdit.xml, /type="soundscaperAutoTune"/u);
	const command = tracktionLiveRackChange(original.liveEdit, edited.liveEdit, edited.project);
	assert.ok(command?.kind === 'setRackEffectSettings');
	assert.equal(command.effectType, 'auto-tune');
	assert.equal(command.settings.amount, 63);
	assert.equal(command.settings.retune, 33);
	assert.equal(command.settings.mix, 75);
});

test('projects a muted MIDI guide at the transport rate and rebuilds when the guide changes', () => {
	function guided(pitch: number) {
		const project = pitchCorrectionProject(100);
		const clip = createMidiClip({ id: 'notes', sourceId: 'guide-source', timelineStartFrame: 1250,
			sourceDurationFrames: 24_000, durationFrames: 24_000, notes: [
				{ id: 'guide-note', startFrame: 750, durationFrames: 8000, pitch, velocity: 80, channel: 0 },
			] });
		const track = project.tracks[0];
		assert.ok(track?.type === 'audio');
		const effect = track.effects[0]!;
		return createSoundscaperProject({ ...project, mixer: undefined, sequences: [{ id: 'main', trackIds: ['track', 'guide'] }],
			primarySequenceId: 'main', sources: [...project.sources, { id: 'guide-source', channelCount: 1, frameCount: 24_000 }],
			tracks: [{ ...track, effects: [{ ...effect, params: { ...effect.params, controlTrackId: 'guide' } }] },
				createMidiTrack({ id: 'guide', clipIds: [clip.id], mute: true })], clips: [...project.clips, clip] });
	}
	const initial = readTracktionLiveEdit(guided(71), { playbackRate: 2 });
	const changed = readTracktionLiveEdit(guided(70), { playbackRate: 2 });
	assert.ok(initial && changed);
	const data = / soundscaperPitchGuide="([^"]+)"/u.exec(initial.liveEdit.xml);
	assert.ok(data?.[1]);
	const bytes = Buffer.from(data[1], 'base64');
	assert.equal(bytes.length, 17);
	assert.deepEqual([bytes.readBigUint64LE(0), bytes.readBigUint64LE(8), bytes[16]], [1000n, 5000n, 71]);
	assert.equal(tracktionLiveRackChange(initial.liveEdit, changed.liveEdit, changed.project), null);

	const project = guided(71);
	const track = project.tracks[0];
	assert.ok(track?.type === 'audio');
	const isolated = readTracktionLiveEdit(createTrackNoiseProfileRenderProject(project, track.id, track.effects));
	assert.ok(isolated);
	assert.match(isolated.liveEdit.xml, / soundscaperPitchGuide="[^"]+"/u);
});

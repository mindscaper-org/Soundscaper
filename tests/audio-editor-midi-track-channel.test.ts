/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { midiFileImportTracks } from '../src/common/editor/midi-file-import-tracks.ts';
import { createMidiTrack } from '../src/common/editor/midi-factory.ts';
import { midiControllerPcmFixture } from './helpers/midi-controller-pcm-fixture.ts';
import { applyMidiExportChannels } from '../src/common/editor/midi-export-channels.ts';
import { parseMidiFile, writeMidiFile } from '../src/common/editor/midi-file.ts';
import { readMidiClip, readMidiTrack } from '../src/common/editor/midi-model.ts';

test('a multichannel import separates note and controller streams into single-channel tracks', () => {
	const notes = [2, 7].map(channel => ({ id: String(channel), pitch: 60, channel, velocity: 90, startFrame: 0, durationFrames: 480 }));
	const events = [2, 7].map(channel => ({ frame: 0, status: 0xb0 | channel, data: [10, channel * 10] }));
	const tracks = midiFileImportTracks({ sampleRate: 48_000, tempos: [], signatures: [],
		tracks: [{ name: 'Keys', durationFrames: 1000, notes, events }] });
	assert.deepEqual(tracks.map(track => track.notes.map(note => note.channel)), [[2], [7]]);
	assert.deepEqual(tracks.map(track => track.events?.map(event => event.status)), [[0xb2], [0xb7]]);
	assert.deepEqual(tracks.map(track => track.durationFrames), [1000, 1000]);
});

test('new MIDI track metadata has an explicit channel', () => {
	assert.equal(readMidiTrack(createMidiTrack())?.channel, 0);
});

test('an export map rewrites notes, program defaults, controller messages and channel-prefixed text', () => {
	const document = { sampleRate: 48_000, tempos: [], signatures: [], tracks: [{ name: 'Mapped', channel: 2, program: 10,
		notes: [{ id: 'note', pitch: 60, velocity: 95, startFrame: 0, durationFrames: 24000, channel: 2 }],
		events: [{ frame: 0, status: 0xb2, data: [10, 30] }, { frame: 0, status: 0xff, metaType: 0x20, data: [2] },
			{ frame: 0, status: 0xff, metaType: 5, data: [65], textChannel: 2 }],
	}] };
	const result = parseMidiFile(writeMidiFile(applyMidiExportChannels(document, ['track'], new Map([['track', 7]]))), { sampleRate: 48_000 });
	const mapped = result.tracks.find(track => track.notes.length)!;
	assert.deepEqual(mapped.notes.map(note => note.channel), [7]);
	assert.ok(mapped.events?.some(event => event.status === 0xc7 && event.data[0] === 10));
	assert.ok(mapped.events?.some(event => event.status === 0xb7 && event.data[1] === 30));
	assert.ok(mapped.events?.some(event => event.metaType === 5 && event.textChannel === 7));
	assert.equal(document.tracks[0]!.notes[0]!.channel, 2);
});

test('adding and moving notes use the destination track channel and publish matching playback', async context => {
	const { controller } = await midiControllerPcmFixture();
	context.after(async () => { await controller.dispose(); });
	const [source] = await controller.actions.midi.importDocument({ sampleRate: controller.project!.sampleRate, tempos: [], signatures: [],
		tracks: [{ name: 'Imported', notes: [], events: [{ frame: 0, status: 0xb3, data: [10, 40] }] }] });
	assert.ok(source?.trackId);
	await controller.actions.midi.addNote(source.clipId, { id: 'added', pitch: 67, velocity: 95, startFrame: 0, durationFrames: 720, channel: 12 });
	const clipData = () => readMidiClip(controller.project?.clips.find(clip => clip.id === source.clipId));
	assert.equal(clipData()?.notes[0]?.channel, 3);
	await assert.rejects(controller.actions.midi.updateNote(source.clipId, 'added', { channel: 7 }), /channels belong to tracks/u);
	const target = await controller.actions.midi.addTrack();
	await controller.actions.edit.commit({ type: 'clip/move', clipId: source.clipId, trackId: target.trackId, timelineStartFrame: 0 });
	assert.equal(clipData()?.notes[0]?.channel, 0);
	assert.equal(clipData()?.interchange?.events[0]?.status, 0xb0);
	await controller.actions.edit.undo();
	assert.equal(clipData()?.notes[0]?.channel, 3);
});

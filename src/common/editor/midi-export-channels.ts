/* SPDX-License-Identifier: AGPL-3.0-only */
import type { MidiFileDocument } from './midi-file-types.ts';
import { midiEventOnChannel, midiNoteOnChannel, midiScoreChannels } from './midi-track-channels.ts';

export type MidiExportChannels = ReadonlyMap<string, number>;

/** Change only delivery routing, after note and controller projection has completed. */
export function applyMidiExportChannels(document: MidiFileDocument, trackIds: readonly string[], channels: MidiExportChannels): MidiFileDocument {
	if (trackIds.length !== document.tracks.length) throw new RangeError('The MIDI tracks changed before export.');
	const ids = new Set(trackIds);
	for (const [id, channel] of channels) {
		if (!ids.has(id) || !Number.isInteger(channel) || channel < 0 || channel > 15) throw new RangeError('Invalid MIDI export channel map.');
	}
	return { ...document, tracks: document.tracks.map((track, index) => {
		const channel = channels.get(trackIds[index]!);
		if (channel === undefined) return track;
		if (midiScoreChannels(track.notes, track.events).length > 1) throw new RangeError('Export channel mapping requires single-channel tracks.');
		return { ...track, channel, notes: track.notes.map(note => midiNoteOnChannel(note, channel)),
			events: track.events?.map(event => midiEventOnChannel(event, channel)) };
	}) };
}

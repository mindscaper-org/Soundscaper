/* SPDX-License-Identifier: AGPL-3.0-only */
import type { MidiFileEvent, MidiFileTrack } from './midi-file-types.ts';
import type { MidiClipData, MidiNote } from './midi-model.ts';

function eventChannel(event: MidiFileEvent): number | undefined {
	return event.status >= 0x80 && event.status < 0xf0 ? event.status & 15 : undefined;
}

export function midiScoreChannels(notes: readonly MidiNote[], events: readonly MidiFileEvent[] = []): number[] {
	const channels = new Set<number>();
	for (const note of notes) channels.add(note.channel);
	for (const event of events) {
		const channel = eventChannel(event);
		if (channel !== undefined) channels.add(channel);
	}
	return [...channels];
}

/** Each lane keeps the source clock and device setup needed for independent playback. */
export function splitMidiTrackChannels<Track extends MidiFileTrack>(track: Track): (Track & { channel: number })[] {
	const channels = midiScoreChannels(track.notes, track.events);
	if (channels.length < 2) return [{ ...track, channel: channels[0] ?? track.channel ?? 0 }];
	return channels.map((channel, index) => ({
		...track, channel,
		name: `${track.name} (Ch ${channel + 1})`,
		notes: track.notes.filter(note => note.channel === channel),
		noteDestinations: track.noteDestinations?.filter(destination => destination.channel === channel),
		events: track.events?.filter(event => {
			const owner = eventChannel(event);
			if (owner !== undefined) return owner === channel;
			if (event.status === 0xf0 || event.status === 0xf7 || event.metaType === 0x09 || event.metaType === 0x21) return true;
			return typeof event.textChannel === 'number' && channels.includes(event.textChannel)
				? event.textChannel === channel : index === 0;
		}),
		...(index === 0 ? {} : { program: undefined }),
	}));
}

export function midiNoteOnChannel(note: MidiNote, channel: number): MidiNote {
	return note.channel === channel ? note : {
		...note, channel, ...(note.onsetStop ? { onsetStop: { ...note.onsetStop, channel } } : {}),
	};
}

export function midiEventOnChannel(event: MidiFileEvent, channel: number): MidiFileEvent {
	const original = eventChannel(event);
	let result = original === undefined || original === channel ? event : { ...event, status: (event.status & 0xf0) | channel };
	if (typeof result.textChannel === 'number') result = { ...result, textChannel: channel };
	if (result.status === 0xff && result.metaType === 0x20) result = { ...result, data: [channel] };
	return result;
}

export function midiClipOnChannel(data: MidiClipData, channel: number): MidiClipData {
	const channels = midiScoreChannels(data.notes, data.interchange?.events);
	if (channels.length > 1) throw new RangeError('This older MIDI clip contains multiple channels and cannot be moved onto a single-channel track.');
	if (channels[0] === channel || channels.length === 0) return data;
	return { ...data, notes: data.notes.map(note => midiNoteOnChannel(note, channel)),
		...(data.interchange ? { interchange: { ...data.interchange, events: data.interchange.events.map(event => midiEventOnChannel(event, channel)) } } : {}) };
}

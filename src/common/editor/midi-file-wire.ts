/* SPDX-License-Identifier: AGPL-3.0-only */

import { parseMidi, type MidiEvent } from 'midi-file';
import { type MidiPortTickEvent } from './midi-file-port-events.ts';
import { decodeMidiFileText } from './midi-file-text.ts';
import { MIDI_FILE_MAX_EVENTS, MIDI_FILE_MAX_TRACKS, midiFileInteger } from './midi-file-types.ts';

interface TickTrack {
	readonly name: string;
	readonly events: readonly MidiPortTickEvent[];
	readonly endTick: number;
	readonly named: boolean;
}

export function readMidiWire(bytes: Uint8Array) {
	const { header, tracks } = parseMidi(bytes, {
		rawMeta: true, maxEvents: MIDI_FILE_MAX_EVENTS, maxTracks: MIDI_FILE_MAX_TRACKS,
	});
	const division = header.ticksPerBeat ?? ((256 - (header.framesPerSecond ?? 0)) << 8) | (header.ticksPerFrame ?? 0);
	return { format: header.format, division, tracks: tracks.map(readTrack) };
}

function readTrack(source: readonly MidiEvent[], index: number): TickTrack {
	const events: MidiPortTickEvent[] = [];
	let tick = 0;
	let name = `MIDI ${index + 1}`;
	let named = false;
	let textChannel: number | null = null;
	for (const message of source) {
		tick = midiFileInteger(tick + message.deltaTime, 0, Number.MAX_SAFE_INTEGER, 'event tick');
		const event = readEvent(message, tick);
		if (event.status < 240) textChannel = null;
		if (event.metaType === 32 && event.data.length === 1 && event.data[0]! <= 15) textChannel = event.data[0]!;
		if (event.metaType === 47) {
			if (event.data.length) throw new RangeError('Invalid MIDI end-of-track event.');
			return { name, events, endTick: tick, named };
		}
		if (event.metaType === 3) {
			if (textChannel !== null) throw new RangeError('A channel-scoped MIDI track name cannot retain its association. Use an unscoped track name.');
			name = decodeMidiFileText(Uint8Array.from(event.data));
			named = true;
		} else if (event.status !== 247 || event.data.length) events.push(event);
	}
	throw new RangeError('MIDI track is missing its end-of-track event.');
}

function readEvent(event: MidiEvent, tick: number): MidiPortTickEvent {
	switch (event.type) {
		case 'unknownMeta': return { tick, status: 255, metaType: event.metatypeByte, data: Array.from(event.data) };
		case 'sysEx': return { tick, status: 240, data: Array.from(event.data) };
		case 'endSysEx': return { tick, status: 247, data: Array.from(event.data) };
		case 'noteOff': return { tick, status: (event.byte9 ? 144 : 128) | event.channel, data: [event.noteNumber, event.velocity] };
		case 'noteOn': return { tick, status: 144 | event.channel, data: [event.noteNumber, event.velocity] };
		case 'noteAftertouch': return { tick, status: 160 | event.channel, data: [event.noteNumber, event.amount] };
		case 'controller': return { tick, status: 176 | event.channel, data: [event.controllerType, event.value] };
		case 'programChange': return { tick, status: 192 | event.channel, data: [event.programNumber] };
		case 'channelAftertouch': return { tick, status: 208 | event.channel, data: [event.amount] };
		case 'pitchBend': return { tick, status: 224 | event.channel, data: [(event.value + 8192) & 127, (event.value + 8192) >> 7] };
		default: throw new TypeError('The MIDI parser did not preserve the raw metadata event.');
	}
}

export function midiWireEvent(event: MidiPortTickEvent, deltaTime: number): MidiEvent {
	const { status, metaType, data } = event;
	if (status === 255) return { type: 'unknownMeta', deltaTime, metatypeByte: metaType!, data };
	if (status === 240) return { type: 'sysEx', deltaTime, data };
	if (status === 247) return { type: 'endSysEx', deltaTime, data };
	const channelEvent = { channel: status & 15, deltaTime };
	switch (status & 240) {
		case 128: return { type: 'noteOff', ...channelEvent, noteNumber: data[0]!, velocity: data[1]! };
		case 144: return { type: 'noteOn', ...channelEvent, noteNumber: data[0]!, velocity: data[1]! };
		case 160: return { type: 'noteAftertouch', ...channelEvent, noteNumber: data[0]!, amount: data[1]! };
		case 176: return { type: 'controller', ...channelEvent, controllerType: data[0]!, value: data[1]! };
		case 192: return { type: 'programChange', ...channelEvent, programNumber: data[0]! };
		case 208: return { type: 'channelAftertouch', ...channelEvent, amount: data[0]! };
		case 224: return { type: 'pitchBend', ...channelEvent, value: data[0]! + data[1]! * 128 - 8192 };
		default: throw new RangeError('Unsupported MIDI event.');
	}
}

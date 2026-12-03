/* SPDX-License-Identifier: AGPL-3.0-only */

import type { LegacyAudioFileFormat } from './legacy-audio-export.ts';
import { parseHeader } from '../../../../desktop/bundled-mpeg-audio-stream.ts';

interface LegacyAudioOutputExpectation {
	readonly frameCount: number;
	readonly sampleRate: number;
	readonly channelCount: number;
	readonly settings?: Readonly<Record<string, unknown>>;
}

type ReadHeader = (offset: number, length: number) => Promise<Uint8Array>;

/** Check the raw elementary stream before the temporary file can be published. */
export async function validateLegacyAudioOutput(
	format: LegacyAudioFileFormat, byteLength: number, expected: LegacyAudioOutputExpectation, read: ReadHeader,
): Promise<void> {
	const { frameCount, sampleRate, channelCount } = expected;
	if (format === 'aptx' || format === 'aptx-hd') {
		check(byteLength === Math.ceil(frameCount / 1024) * (format === 'aptx' ? 1024 : 1536));
		return;
	}
	if (format === 'g722' || format === 'g726' || format === 'g726le') {
		check(byteLength === Math.ceil(frameCount / 2));
		return;
	}
	if (format === 'g723-1') {
		check(byteLength === Math.ceil(frameCount / 240) * 24);
		for (let offset = 0; offset < byteLength; offset += 24) check(((await read(offset, 1))[0]! & 3) === 0);
		return;
	}
	if (format === 'g711-alaw' || format === 'g711-mulaw') {
		await validateG711Wave(format, byteLength, frameCount, read);
		return;
	}
	if (format === 'aac-adts') {
		await validateAdts(byteLength, expected, read);
		return;
	}
	if (format === 'mp2-lsf') {
		await validateMp2Lsf(byteLength, expected, read);
		return;
	}
	let count = 0;
	for (let offset = 0; offset < byteLength; count++) {
		const header = await read(offset, format === 'eac3' ? 6 : 12);
		const length = format === 'eac3'
			? eac3PacketLength(header, sampleRate, channelCount, Number(expected.settings?.bitrateKbps))
			: format === 'dts' ? dtsPacketLength(header, channelCount)
				: losslessPacketLength(header, format, count === 0, sampleRate, channelCount);
		check(length >= header.length && length <= byteLength - offset);
		offset += length;
	}
	const samplesPerPacket = format === 'eac3' ? 1536 : format === 'dts' ? 512 : sampleRate / 1200;
	check(count === Math.ceil((frameCount + (format === 'eac3' ? 256 : 0)) / samplesPerPacket));
}

async function validateMp2Lsf(byteLength: number, expected: LegacyAudioOutputExpectation, read: ReadHeader): Promise<void> {
	let frames = 0;
	for (let offset = 0; offset < byteLength; frames++) {
		const header = parseHeader(await read(offset, 4), 0);
		check(header.format === 'mp2' && header.mpegVersion === 2 && !header.crcProtected
			&& header.sampleRate === expected.sampleRate && header.channelCount === expected.channelCount
			&& header.bitrateKbps === expected.settings?.bitrateKbps
			&& header.frameBytes >= 4 && header.frameBytes <= byteLength - offset);
		offset += header.frameBytes;
	}
	check(frames === Math.ceil(expected.frameCount / 1152));
}

async function validateG711Wave(format: 'g711-alaw' | 'g711-mulaw', byteLength: number, frames: number, read: ReadHeader): Promise<void> {
	const bytes = await read(0, 58);
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const tag = format === 'g711-alaw' ? 6 : 7;
	check(byteLength === 58 + frames + (frames & 1)
		&& view.getUint32(0) === 0x52494646 && view.getUint32(4, true) === byteLength - 8
		&& view.getUint32(8) === 0x57415645 && view.getUint32(12) === 0x666d7420 && view.getUint32(16, true) === 18
		&& view.getUint16(20, true) === tag && view.getUint16(22, true) === 1
		&& view.getUint32(24, true) === 8_000 && view.getUint32(28, true) === 8_000
		&& view.getUint16(32, true) === 1 && view.getUint16(34, true) === 8 && view.getUint16(36, true) === 0
		&& view.getUint32(38) === 0x66616374 && view.getUint32(42, true) === 4 && view.getUint32(46, true) === frames
		&& view.getUint32(50) === 0x64617461 && view.getUint32(54, true) === frames);
	if (frames & 1) check((await read(byteLength - 1, 1))[0] === 0);
}

async function validateAdts(byteLength: number, expected: LegacyAudioOutputExpectation, read: ReadHeader): Promise<void> {
	let frames = 0;
	for (let offset = 0; offset < byteLength; frames++) {
		const header = await read(offset, 7);
		const rateIndex = (header[2]! >>> 2) & 15;
		const channels = ((header[2]! & 1) << 2) | (header[3]! >>> 6);
		const length = ((header[3]! & 3) << 11) | (header[4]! << 3) | (header[5]! >>> 5);
		check(header[0] === 0xff && header[1] === 0xf1 && header[2]! >>> 6 === 1
			&& [48_000, 44_100, 32_000][rateIndex - 3] === expected.sampleRate && channels === expected.channelCount
			&& (header[6]! & 3) === 0 && length > 7 && length <= byteLength - offset);
		offset += length;
	}
	check(frames === Math.ceil(expected.frameCount / 1024) + 1);
}

function eac3PacketLength(input: Uint8Array, rate: number, channels: number, bitrateKbps: number): number {
	const length = (((input[2]! & 7) << 8) | input[3]!) * 2 + 2;
	const profile = input[4]!;
	const channelMode = channels === 1 ? 2 : channels === 2 ? 4 : 15;
	const lowerLength = 2 * Math.floor(bitrateKbps * 1000 * 1536 / rate / 16);
	check(input[0] === 0x0b && input[1] === 0x77 && (input[2]! & 0xf8) === 0
		&& input[5]! >>> 3 === 16 && [48_000, 44_100, 32_000][profile >>> 6] === rate
		&& (profile & 0x30) === 0x30 && (profile & 0xf) === channelMode
		&& (length === lowerLength || length === lowerLength + 2));
	return length;
}

function dtsPacketLength(input: Uint8Array, channels: number): number {
	const header = new DataView(input.buffer, input.byteOffset, input.byteLength);
	const blocks = ((input[4]! & 1) << 6) + (input[5]! >>> 2) + 1;
	const length = ((input[5]! & 3) << 12) + (input[6]! << 4) + (input[7]! >>> 4) + 1;
	const channelMode = ((input[7]! & 15) << 2) + (input[8]! >>> 6);
	const lfeMode = (input[10]! >>> 1) & 3;
	check(header.getUint32(0) === 0x7ffe8001 && blocks === 16 && length === 1024
		&& (input[8]! >>> 2 & 15) === 13 && (input[10]! & 0x10) === 0
		&& channelMode === (channels === 1 ? 0 : channels === 2 ? 2 : 9) && lfeMode === (channels === 6 ? 2 : 0));
	return length;
}

function losslessPacketLength(input: Uint8Array, format: 'mlp' | 'truehd', first: boolean, rate: number, channels: number): number {
	const header = new DataView(input.buffer, input.byteOffset, input.byteLength);
	const sync = header.getUint32(4);
	const major = (sync >>> 8) === 0xf8726f;
	check(!first || major);
	if (major) {
		const stream = header.getUint32(8);
		const rateCode = format === 'mlp' ? (stream >>> 20) & 15 : stream >>> 28;
		const channelCode = format === 'mlp' ? stream & 31 : (stream >>> 15) & 31;
		const expectedChannels = format === 'mlp' ? channels - 1 : channels === 1 ? 2 : 1;
		check(sync === (format === 'mlp' ? 0xf8726fbb : 0xf8726fba)
			&& rateCode === (rate === 48_000 ? 0 : 1) && channelCode === expectedChannels);
	}
	return (header.getUint16(0) & 0xfff) * 2;
}

function check(valid: boolean): asserts valid {
	if (!valid) throw new RangeError('The encoded audio does not match the requested raw stream profile.');
}

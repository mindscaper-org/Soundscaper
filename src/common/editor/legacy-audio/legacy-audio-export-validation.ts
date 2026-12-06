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
	if (format === 'ape') {
		const { validateApeOutput } = await import('../ape/ape-output-validation.ts');
		await validateApeOutput(byteLength, expected, read);
		return;
	}
	const { frameCount, sampleRate, channelCount } = expected;
	if (format === 'aptx' || format === 'aptx-hd') {
		check(byteLength === Math.ceil(frameCount / 1024) * (format === 'aptx' ? 1024 : 1536));
		return;
	}
	if (format === 'g722' || format === 'g726' || format === 'g726le') {
		const padding = format === 'g722' ? 22 : 0;
		check(byteLength === Math.ceil((frameCount + padding) / 2));
		return;
	}
	if (format === 'g723-1') {
		check(byteLength === Math.ceil(frameCount / 240) * 24);
		const batchBytes = 24 * 1024;
		for (let offset = 0; offset < byteLength; offset += batchBytes) {
			const packets = await read(offset, Math.min(batchBytes, byteLength - offset));
			for (let packet = 0; packet < packets.length; packet += 24) check((packets[packet]! & 3) === 0);
			await yieldToExportUi();
		}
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
	if (format === 'mlp' || format === 'truehd') {
		await validateLossless(format, byteLength, expected, read);
		return;
	}
	const dolby = format === 'eac3';
	const packetCount = dolby ? Math.ceil((frameCount + 256) / 1536) : Math.ceil(frameCount / 512);
	let offset = 0;
	for (let count = 0; count < packetCount; count++) {
		const header = await read(offset, dolby ? 6 : 12);
		const length = dolby ? eac3PacketLength(header, sampleRate, channelCount, Number(expected.settings?.bitrateKbps))
			: dtsPacketLength(header, channelCount);
		check(length >= header.length && length <= byteLength - offset);
		offset += length;
		if ((count + 1) % 2048 === 0) await yieldToExportUi();
	}
	check(offset === byteLength);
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
		if ((frames + 1) % 2048 === 0) await yieldToExportUi();
	}
	check(frames === Math.ceil((expected.frameCount + 481) / 1152));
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
			&& (header[5]! & 31) === 31 && header[6] === 0xfc && length > 7 && length <= byteLength - offset);
		offset += length;
		if ((frames + 1) % 2048 === 0) await yieldToExportUi();
	}
	check(frames === Math.ceil(expected.frameCount / 1024) + 1);
}

function eac3PacketLength(input: Uint8Array, rate: number, channels: number, bitrateKbps: number): number {
	const length = (((input[2]! & 7) << 8) | input[3]!) * 2 + 2;
	const profile = input[4]!;
	const channelMode = channels === 1 ? 2 : channels === 2 ? 4 : 15;
	const frameWords = bitrateKbps * 1000 * 1536 / rate / 16;
	check(input[0] === 0x0b && input[1] === 0x77 && (input[2]! & 0xf8) === 0
		&& input[5]! >>> 3 === 16 && [48_000, 44_100, 32_000][profile >>> 6] === rate
		&& (profile & 0x30) === 0x30 && (profile & 0xf) === channelMode
		&& (length === 2 * Math.floor(frameWords) || length === 2 * Math.ceil(frameWords)));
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

async function validateLossless(format: 'mlp' | 'truehd', byteLength: number, expected: LegacyAudioOutputExpectation, read: ReadHeader): Promise<void> {
	const samplesPerPacket = expected.sampleRate / 1200;
	const packetCount = Math.max(16, Math.ceil(expected.frameCount / samplesPerPacket));
	const batchBytes = 256 * 1024;
	let count = 0;
	let offset = 0;
	while (offset < byteLength && count < packetCount) {
		const input = await read(offset, Math.min(batchBytes, byteLength - offset));
		const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
		let cursor = 0;
		while (cursor + 8 <= input.length && count < packetCount) {
			const length = (view.getUint16(cursor) & 0xfff) * 2;
			check(length >= 8 && length <= byteLength - offset - cursor);
			check(view.getUint16(cursor + 2) === ((count - 1) * samplesPerPacket & 0xffff));
			const sync = view.getUint32(cursor + 4);
			const major = (sync >>> 8) === 0xf8726f;
			check(count !== 0 || major);
			if (major) {
				check(length >= 32);
				if (cursor + 12 > input.length) break;
				validateLosslessMajorSync(format, sync, view.getUint32(cursor + 8), expected);
			}
			cursor += length;
			count++;
		}
		check(cursor > 0);
		offset += cursor;
		if (offset < byteLength && count < packetCount) await yieldToExportUi();
	}
	check(count === packetCount && offset === byteLength);
}

function validateLosslessMajorSync(format: 'mlp' | 'truehd', sync: number, stream: number, expected: LegacyAudioOutputExpectation): void {
	const { sampleRate, channelCount } = expected;
	const rateCode = format === 'mlp' ? (stream >>> 20) & 15 : stream >>> 28;
	const channelCode = format === 'mlp' ? stream & 31 : (stream >>> 15) & 31;
	const expectedChannels = format === 'mlp' ? channelCount - 1 : channelCount === 1 ? 2 : 1;
	check(sync === (format === 'mlp' ? 0xf8726fbb : 0xf8726fba)
		&& rateCode === (sampleRate === 48_000 ? 0 : 1) && channelCode === expectedChannels);
}

function yieldToExportUi(): Promise<void> {
	return new Promise(resolve => { setTimeout(resolve, 0); });
}

function check(valid: boolean): asserts valid {
	if (!valid) throw new RangeError('The encoded audio does not match the requested raw stream profile.');
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import { crc32 } from '../wavpack/pcm.js';

const RATES = [44_100, 48_000, 37_800, 32_000];
const PRE_ROLL = 481;
const FRAMES_PER_PACKET = 4;
const SAMPLES_PER_FRAME = 1152;

export async function validateMusepackOutput(
	size: number,
	expected: Readonly<{ frameCount: number; sampleRate: number; channelCount: number }>,
	read: (offset: number, length: number) => Promise<Uint8Array>,
): Promise<void> {
	if (size < 16 || text(await read(0, 4)) !== 'MPCK') throw invalidFile();
	let offset = 4, audioPackets = 0;
	for (const expectedKey of ['SH', 'RG', 'EI']) {
		const block = await readBlock(offset);
		if (block.key !== expectedKey || block.length > 32 || block.length < 1) throw invalidFile();
		if (expectedKey === 'SH') {
			const header = await read(block.body, block.length);
			if (header.length < 9 || header[4] !== 8 || crc32(header.subarray(4)) !== new DataView(header.buffer, header.byteOffset, header.byteLength).getUint32(0)) {
				throw invalidFile();
			}
			const frames = variableInteger(header, 5);
			const skip = variableInteger(header, frames.end);
			if (frames.value !== expected.frameCount || skip.value !== 0 || skip.end + 2 !== header.length
				|| RATES[header[skip.end]! >> 5] !== expected.sampleRate || (header[skip.end + 1]! >> 4) + 1 !== expected.channelCount
				|| 1 << (2 * (header[skip.end + 1]! & 7)) !== FRAMES_PER_PACKET) throw invalidFile();
		}
		offset = block.body + block.length;
	}
	while (offset < size) {
		const { key, body, length } = await readBlock(offset);
		offset = body + length;
		if (key === 'SE' && length === 0 && offset === size && audioPackets === Math.ceil((expected.frameCount + PRE_ROLL) / (FRAMES_PER_PACKET * SAMPLES_PER_FRAME))) return;
		if (key !== 'AP' || length < 1 || length > FRAMES_PER_PACKET * 4352) throw invalidFile();
		audioPackets++;
	}
	throw invalidFile();

	async function readBlock(start: number) {
		if (size - start < 3) throw invalidFile();
		const header = await read(start, Math.min(7, size - start));
		const { value, end } = variableInteger(header, 2);
		if (value < end || start + value > size) throw invalidFile();
		return { key: text(header.subarray(0, 2)), body: start + end, length: value - end };
	}
}

function variableInteger(bytes: Uint8Array, start: number): Readonly<{ value: number; end: number }> {
	let value = 0;
	for (let i = start; i < bytes.length && i - start < 5; i++) {
		const byte = bytes[i]!;
		value = value * 128 + (byte & 127);
		if (!(byte & 128)) return { value, end: i + 1 };
	}
	throw invalidFile();
}

function text(bytes: Uint8Array): string { return String.fromCharCode(...bytes); }
function invalidFile(): Error { return new Error('The rendered Musepack file does not match the requested audio geometry or is incomplete.'); }

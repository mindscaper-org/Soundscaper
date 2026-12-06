/* SPDX-License-Identifier: AGPL-3.0-only */

import { APE_FRAME_SAMPLES } from './ape-export-profile.ts';

const HEADER_BYTES = 76;

/** Validate the finalized descriptor, audio extent and seek table before publication. */
export async function validateApeOutput(byteLength: number,
	expected: Readonly<{ frameCount: number; channelCount: number; sampleRate: number }>,
	read: (offset: number, length: number) => Promise<Uint8Array>,
): Promise<void> {
	const header = await read(0, HEADER_BYTES);
	const view = dataView(header);
	const packetCount = Math.ceil(expected.frameCount / APE_FRAME_SAMPLES);
	const seekBytes = packetCount * 4;
	const firstPacket = HEADER_BYTES + seekBytes;
	const audioBytes = view.getUint32(24, true);
	if (view.getUint32(0) !== 0x4d414320 || view.getUint16(4, true) !== 3990
		|| view.getUint32(8, true) !== 52 || view.getUint32(12, true) !== 24 || view.getUint32(16, true) !== seekBytes
		|| view.getUint32(20, true) !== 0 || view.getUint32(28, true) !== 0 || view.getUint32(32, true) !== 0
		|| audioBytes < packetCount * 4 || firstPacket + audioBytes !== byteLength
		|| view.getUint16(52, true) !== 2000 || view.getUint16(54, true) !== 32
		|| view.getUint32(56, true) !== APE_FRAME_SAMPLES || view.getUint32(64, true) !== packetCount
		|| view.getUint32(60, true) !== expected.frameCount - (packetCount - 1) * APE_FRAME_SAMPLES
		|| view.getUint16(68, true) !== 24 || view.getUint16(70, true) !== expected.channelCount
		|| view.getUint32(72, true) !== expected.sampleRate) throw invalidApe();
	const seek = dataView(await read(HEADER_BYTES, seekBytes));
	let previous = firstPacket - 1;
	for (let offset = 0; offset < seekBytes; offset += 4) {
		const next = seek.getUint32(offset, true);
		if (next <= previous || next > byteLength - 4 || (offset === 0 && next !== firstPacket)) throw invalidApe();
		previous = next;
	}
}

function dataView(bytes: Uint8Array): DataView {
	return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function invalidApe(): Error { return new Error('The exported Monkey’s Audio file does not match the requested PCM geometry.'); }

/* SPDX-License-Identifier: AGPL-3.0-only */

import type { WmvAudioGeometry, WmvExportFormat, WmvGeometry } from './wmv-profile.ts';

const HEADER = '3026b2758e66cf11a6d900aa0062ce6c';
const FILE_PROPERTIES = 'a1dcab8c47a9cf118ee400c00c205365';
const STREAM_PROPERTIES = '9107dcb7b7a9cf118ee600c00c205365';
const DATA = '3626b2758e66cf11a6d900aa0062ce6c';
const VIDEO_MEDIA = 'c0ef19bc4d5bcf11a8fd00805f5c442b';
const AUDIO_MEDIA = '409e69f84d5bcf11a8fd00805f5c442b';
const WMV1 = 0x31564d57;
const WMV2 = 0x32564d57;

export const WMV_ASF_PREFIX_BYTES = 4096;

type ExpectedWmv = Readonly<{ format: WmvExportFormat; frameCount?: number }>
	& Partial<WmvAudioGeometry & WmvGeometry>;

/** Verify the finalized ASF extent, packet count, codecs, and emitted stream geometry. */
export function validateWmvAsf(bytes: Uint8Array, size: number, expected: ExpectedWmv): void {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (bytes.byteLength < 30 || guid(bytes, 0) !== HEADER) invalid();
	const header = Number(view.getBigUint64(16, true));
	const count = view.getUint32(24, true);
	if (header < 30 || header + 50 > bytes.byteLength || header + 50 > WMV_ASF_PREFIX_BYTES
		|| count < 4 || count > 16 || bytes[28] !== 1 || bytes[29] !== 2 || guid(bytes, header) !== DATA) invalid();
	const dataBytes = view.getBigUint64(header + 16, true);
	const dataPackets = view.getBigUint64(header + 40, true);
	if (!Number.isSafeInteger(size) || BigInt(header) + dataBytes > BigInt(size)
		|| dataBytes <= 50n || dataPackets === 0n) invalid();
	let file = false, picture = false, audio = false;
	let objects = 0, offset = 30;
	for (; offset < header; objects++) {
		if (header - offset < 24 || objects >= count) invalid();
		const objectBytes = Number(view.getBigUint64(offset + 16, true));
		if (objectBytes < 24 || objectBytes > header - offset) invalid();
		const kind = guid(bytes, offset);
		if (kind === FILE_PROPERTIES) {
			if (file) invalid();
			validateFile(view, bytes, offset, objectBytes, header, size, dataBytes, dataPackets, expected);
			file = true;
		} else if (kind === STREAM_PROPERTIES) {
			if (objectBytes < 78 || (view.getUint16(offset + 72, true) & 0x8000)) invalid();
			const typeBytes = view.getUint32(offset + 64, true);
			if (typeBytes + view.getUint32(offset + 68, true) > objectBytes - 78) invalid();
			const media = guid(bytes, offset + 24);
			const start = offset + 78;
			if (media === VIDEO_MEDIA && !picture) {
				if (typeBytes < 51 || view.getUint32(start + 27, true) !== (expected.format === 'wmv7' ? WMV1 : WMV2)
					|| !dimensionMatches(view.getUint32(start, true), view.getUint32(start + 15, true), expected.width)
					|| !dimensionMatches(view.getUint32(start + 4, true), view.getUint32(start + 19, true), expected.height)) invalid();
				picture = true;
			} else if (media === AUDIO_MEDIA && !audio) {
				if (typeBytes < 18 || view.getUint16(start, true) !== 0x161) invalid();
				const channels = view.getUint16(start + 2, true);
				const rate = view.getUint32(start + 4, true);
				if ((channels !== 1 && channels !== 2) || (rate !== 44_100 && rate !== 48_000)
					|| (expected.channelCount !== undefined && expected.channelCount !== channels)
					|| (expected.sampleRate !== undefined && expected.sampleRate !== rate)) invalid();
				audio = true;
			} else invalid();
		}
		offset += objectBytes;
	}
	if (offset !== header || objects !== count || !file || !picture || (expected.channelCount !== undefined && audio !== (expected.channelCount > 0))) invalid();
}

function validateFile(
	view: DataView, bytes: Uint8Array, offset: number, length: number, dataOffset: number,
	size: number, dataBytes: bigint, packets: bigint, expected: ExpectedWmv,
): void {
	if (length !== 104 || view.getBigUint64(offset + 40, true) !== BigInt(size)
		|| view.getBigUint64(offset + 56, true) !== packets || view.getUint32(offset + 88, true) !== 2
		|| guid(bytes, offset + 24) !== guid(bytes, dataOffset + 24)) invalid();
	const packetSize = view.getUint32(offset + 92, true);
	if (packetSize < 256 || packetSize !== view.getUint32(offset + 96, true) || packets * BigInt(packetSize) !== dataBytes - 50n) invalid();
	const durationTicks = view.getBigUint64(offset + 64, true) - view.getBigUint64(offset + 80, true) * 10_000n;
	if (durationTicks <= 0n) invalid();
	if (expected.frameCount !== undefined && expected.frameRate) {
		const expectedSeconds = expected.frameCount * expected.frameRate.den / expected.frameRate.num;
		const actualSeconds = Number(durationTicks) / 10_000_000;
		// ASF rounds to milliseconds. WMA audio may also end on the next overlap boundary.
		if (Math.abs(actualSeconds - expectedSeconds) > (expected.channelCount ? 0.1 : 0.002)) invalid();
	}
}

function dimensionMatches(container: number, bitmap: number, expected?: number): boolean {
	return container > 0 && container % 2 === 0 && bitmap === container && (expected === undefined || container === expected);
}

function guid(bytes: Uint8Array, offset: number): string {
	return Array.from(bytes.subarray(offset, offset + 16), byte => byte.toString(16).padStart(2, '0')).join('');
}

function invalid(): never {
	throw new Error('The WMV export is not a finalized ASF file with the requested streams.');
}

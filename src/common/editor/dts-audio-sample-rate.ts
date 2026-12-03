/* SPDX-License-Identifier: AGPL-3.0-only */

const STANDARD_RATES = new Map([[3, 32_000], [8, 44_100], [13, 48_000]]);

const CORE_SYNC_WORDS = new Set([0x7ffe8001, 0xfe7f0180, 0x1fffe800, 0xff1f00e8]);
export const DTS_CORE_HEADER_BYTES = 18;

/** Raw core frames (16/14-bit, both byte orders), an extension substream, or a chunked file. */
export function inspectDtsStorageFormat(bytes: Uint8Array): 'dts' | 'dtshd' | null {
	if (bytes.byteLength < 4) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const sync = view.getUint32(0);
	if (CORE_SYNC_WORDS.has(sync) || sync === 0x64582025) return 'dts';
	return sync === 0x44545348 && bytes.byteLength >= 8 && view.getUint32(4) === 0x44484452 ? 'dtshd' : null;
}

/** ETSI TS102114 §5.3: complete 16-bit big-endian core frames own their clock. */
export function inspectDtsAudioSampleRate(bytes: Uint8Array): number | null {
	let offset = 0, sampleRate: number | null = null;
	for (let frames = 0; offset < bytes.length && frames < 1_000_000; frames++) {
		const header = readDtsCoreFrameHeader(bytes, offset);
		if (!header || header.byteLength > bytes.length - offset || sampleRate !== null && header.sampleRate !== sampleRate) return null;
		offset += header.byteLength;
		sampleRate = header.sampleRate;
	}
	return offset === bytes.length ? sampleRate : null;
}

/** Read the 16-bit core header only. Reject optional extensions and termination frames. */
export function readDtsCoreFrameHeader(bytes: Uint8Array, offset: number, littleEndian = false): Readonly<{ byteLength: number; sampleRate: number }> | null {
	if (offset < 0 || bytes.length - offset < DTS_CORE_HEADER_BYTES) return null;
	const swap = littleEndian ? 1 : 0;
	const byte = (index: number) => bytes[offset + (index ^ swap)]!;
	if (byte(0) !== 0x7f || byte(1) !== 0xfe || byte(2) !== 0x80 || byte(3) !== 1) return null;
	const blocks = ((byte(4) & 1) * 64 + (byte(5) >>> 2)) + 1;
	const byteLength = ((byte(5) & 3) * 4096 + byte(6) * 16 + (byte(7) >>> 4)) + 1;
	const channelMode = (byte(7) & 15) * 4 + (byte(8) >>> 6);
	const sampleRate = STANDARD_RATES.get(byte(8) >>> 2 & 15);
	if ((byte(4) & 0xfc) !== 0xfc || blocks % 8 !== 0 || byteLength < 96 || channelMode > 15 || !sampleRate
		|| byte(9) & 16 || byte(10) & 0xf0 || (byte(10) >>> 1 & 3) === 3) return null;
	return { byteLength, sampleRate };
}

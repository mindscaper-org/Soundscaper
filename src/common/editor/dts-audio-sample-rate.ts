/* SPDX-License-Identifier: AGPL-3.0-only */

const STANDARD_RATES = new Map([[3, 32_000], [8, 44_100], [13, 48_000]]);

const CORE_SYNC_WORDS = new Set([0x7ffe8001, 0xfe7f0180, 0x1fffe800, 0xff1f00e8]);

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
		if (bytes.length - offset < 18 || bytes[offset] !== 0x7f || bytes[offset + 1] !== 0xfe
			|| bytes[offset + 2] !== 0x80 || bytes[offset + 3] !== 1) return null;
		// Normal frames have 32-sample blocks; termination/extension rates are not inferred.
		const blocks = ((bytes[offset + 4]! & 1) * 64 + (bytes[offset + 5]! >>> 2)) + 1;
		const length = ((bytes[offset + 5]! & 3) * 4096 + bytes[offset + 6]! * 16 + (bytes[offset + 7]! >>> 4)) + 1;
		const channelMode = (bytes[offset + 7]! & 15) * 4 + (bytes[offset + 8]! >>> 6);
		const rate = STANDARD_RATES.get(bytes[offset + 8]! >>> 2 & 15);
		if ((bytes[offset + 4]! & 0xfc) !== 0xfc || blocks % 8 !== 0 || length < 96
			|| length > bytes.length - offset || channelMode > 15 || !rate
			|| bytes[offset + 9]! & 16 || bytes[offset + 10]! & 0xf0
			|| (bytes[offset + 10]! >>> 1 & 3) === 3 || sampleRate !== null && rate !== sampleRate) return null;
		offset += length; sampleRate = rate;
	}
	return offset === bytes.length ? sampleRate : null;
}

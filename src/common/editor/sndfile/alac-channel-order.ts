/* SPDX-License-Identifier: AGPL-3.0-only */

// Apple Lossless element order expressed as positions in standard PCM speaker order.
// Mono and stereo already use PCM order.
const CODED_CHANNEL_ORDER: readonly (readonly number[] | undefined)[] = [
	undefined, undefined, undefined,
	[2, 0, 1],
	[2, 0, 1, 3],
	[2, 0, 1, 3, 4],
	[2, 0, 1, 4, 5, 3],
	[2, 0, 1, 4, 5, 6, 3],
	[2, 6, 7, 0, 1, 4, 5, 3],
];

export function alacCodedChannelOrder(channelCount: number): readonly number[] | undefined {
	return CODED_CHANNEL_ORDER[channelCount];
}

/** libsndfile expects ALAC element order. Move complete Float32 words without changing their bits. */
export function reorderAlacPcmWords(bytes: Uint8Array, order: readonly number[]): void {
	const samples = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
	const frame = new Uint32Array(order.length);
	for (let offset = 0; offset < samples.length; offset += frame.length) {
		for (let channel = 0; channel < frame.length; channel++) frame[channel] = samples[offset + channel]!;
		for (let channel = 0; channel < frame.length; channel++) samples[offset + channel] = frame[order[channel]!]!;
	}
}

export function restoreAlacPcmChannelOrder<T>(planes: T[], order: readonly number[]): T[] {
	const restored = planes.slice();
	for (const [coded, pcm] of order.entries()) restored[pcm] = planes[coded]!;
	return restored;
}

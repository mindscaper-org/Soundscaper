/* SPDX-License-Identifier: AGPL-3.0-only */

import { VIDEO_TIMING_ASSET_MAXIMUM_FRAMES } from './video-timing-asset-reference.ts';
import type { VideoTimingDemuxReader } from './video-timing-demux-reader.ts';

interface ProgressiveTrack {
	readonly trackId: number;
	readonly timescale: number;
	readonly sampleCount: number;
	readonly mediaStart: bigint;
	readonly leadingDelay: bigint;
}

/** Bound the library's sample expansion using the independently declared sample count. */
export function boundedTimingRuns(bytes: Uint8Array, sampleCount: number): boolean {
	if (sampleCount < 1 || sampleCount > VIDEO_TIMING_ASSET_MAXIMUM_FRAMES || bytes.length < 8) return false;
	const fields = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const runs = fields.getUint32(4);
	const end = 8 + runs * 8;
	if (end > bytes.length || runs > sampleCount) return false;
	let counted = 0;
	for (let cursor = 8; cursor < end; cursor += 8) {
		counted += fields.getUint32(cursor);
		if (counted > sampleCount) return false;
	}
	return counted === sampleCount;
}

/** Read decode-order timing for progressive samples whose presentation and decode order coincide. */
export async function readProgressiveIsoSampleTiming(
	reader: VideoTimingDemuxReader,
	trackContract: ProgressiveTrack,
	signal?: AbortSignal,
): Promise<{ durations: bigint[]; composition: bigint[] } | null> {
	const { trackId, timescale, sampleCount, mediaStart, leadingDelay } = trackContract;
	if (sampleCount < 1 || sampleCount > VIDEO_TIMING_ASSET_MAXIMUM_FRAMES) return null;
	const offset = mediaStart - leadingDelay;
	if (!Number.isSafeInteger(Number(offset))) return null;
	const { CustomSource, EncodedPacketSink, Input, MP4, QTFF } = await import('mediabunny');
	const source = new CustomSource({ getSize: () => reader.byteLength, read: (start, end) => reader.read(start, end - start) });
	const input = new Input({ source, formats: [MP4, QTFF] });
	try {
		const track = (await input.getVideoTracks()).find(candidate => candidate.id === trackId);
		if (!track || await track.getTimeResolution() !== timescale) return null;
		const durations: bigint[] = [];
		const composition: bigint[] = [];
		let nextTick = 0n;
		const packets = new EncodedPacketSink(track);
		for await (const packet of packets.packets(undefined, undefined, { metadataOnly: true })) {
			signal?.throwIfAborted();
			if (durations.length >= sampleCount) return null;
			const duration = exactTick(packet.duration, timescale);
			const presentation = exactTick(packet.timestamp, timescale);
			if (duration === null || duration <= 0n || presentation === null || presentation + offset !== nextTick) return null;
			durations.push(duration);
			composition.push(nextTick);
			nextTick += duration;
		}
		return durations.length === sampleCount ? { durations, composition } : null;
	} finally {
		input.dispose();
	}
}

function exactTick(seconds: number, timescale: number): bigint | null {
	const value = seconds * timescale;
	const tick = Math.round(value);
	// The adjacent integer must remain distinguishable after the packet API's float conversion.
	if (!Number.isSafeInteger(tick) || Math.abs(value) >= 2 ** 48 || Math.abs(tick - value) > 0.125) return null;
	return BigInt(tick);
}

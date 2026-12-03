/* SPDX-License-Identifier: AGPL-3.0-only */

/**
 * Exact video frame timing read from a Matroska or WebM segment.
 *
 * Matroska states timing as integers too, but spreads it out: the segment names
 * a timecode scale in nanoseconds, each cluster names its own base timecode, and
 * every block carries a signed offset from that base. Blocks written live — by a
 * recorder that cannot know a length in advance — sit inside elements of unknown
 * size, so the walk below is a single forward scan that tracks the most recent
 * cluster base rather than a descent into sized containers.
 */

import {
	bigEndianUnsigned,
	throwIfAborted,
	type VideoTimingDemuxReader,
} from './video-timing-demux-reader.ts';
import { VIDEO_TIMING_ASSET_MAXIMUM_FRAMES } from './video-timing-asset-reference.ts';
import type { VideoTimingDemuxTrack } from './video-timing-demux-isobmff.ts';

const ELEMENT = Object.freeze({
	segment: 0x1853_8067,
	info: 0x1549_a966,
	timecodeScale: 0x2a_d7b1,
	tracks: 0x1654_ae6b,
	trackEntry: 0xae,
	trackNumber: 0xd7,
	trackType: 0x83,
	defaultDuration: 0x23_e383,
	cluster: 0x1f43_b675,
	clusterTimecode: 0xe7,
	simpleBlock: 0xa3,
	blockGroup: 0xa0,
	block: 0xa1,
	blockDuration: 0x9b,
});
const CONTAINERS = new Set<number>([
	ELEMENT.segment, ELEMENT.info, ELEMENT.tracks, ELEMENT.trackEntry,
	ELEMENT.cluster, ELEMENT.blockGroup,
]);
const TRACK_TYPE_VIDEO = 1n;
const TRACK_CLOCK_ADJUSTMENTS = new Set([0x56aa, 0x2331_4f, 0x537f]);
const NANOSECONDS_PER_SECOND = 1_000_000_000n;
const MAXIMUM_LEAF_BYTES = 8;
const HEADER_BYTES = 24;
const BLOCK_HEADER_BYTES = 12;

interface Element {
	readonly id: number;
	readonly body: number;
	readonly end: number;
	readonly unknownSize: boolean;
	readonly prefix: Uint8Array;
}

interface Block {
	readonly ticks: bigint;
	readonly durationTicks: bigint | null;
}

interface ScanState {
	timecodeScale: bigint;
	videoTrackNumber: bigint | null;
	videoDefaultDurationNs: bigint | null;
	pendingTrackNumber: bigint | null;
	pendingTrackType: bigint | null;
	pendingDefaultDurationNs: bigint | null;
	pendingTrackClockAdjustment: boolean;
	clusterFirstBlock: number;
	clusterTimecode: bigint;
	pendingBlockDuration: bigint | null;
	needsDecoderTiming: boolean;
	readonly blocks: Block[];
}

interface MatroskaVideoTiming extends VideoTimingDemuxTrack {
	readonly ticksPerTimecode: bigint;
	readonly originTimecode: bigint;
	readonly hasDeclaredPictureTiming: boolean;
	readonly needsDecoderTiming: boolean;
}

/**
 * Read the video track's exact presentation timing, or null when the segment
 * does not describe one completely enough to persist.
 */
export async function demuxMatroskaVideoTiming(
	reader: VideoTimingDemuxReader,
	options: Readonly<{ signal?: AbortSignal }> = {},
): Promise<MatroskaVideoTiming | null> {
	const state: ScanState = {
		timecodeScale: 1_000_000n,
		videoTrackNumber: null,
		videoDefaultDurationNs: null,
		pendingTrackNumber: null,
		pendingTrackType: null,
		pendingDefaultDurationNs: null,
		pendingTrackClockAdjustment: false,
		clusterFirstBlock: 0,
		clusterTimecode: 0n,
		pendingBlockDuration: null,
		needsDecoderTiming: false,
		blocks: [],
	};
	const complete = await scan(reader, 0, reader.byteLength, state, options.signal);
	if (!complete || state.blocks.length === 0) return null;
	if (state.timecodeScale <= 0n) return null;

	const ordered = [...state.blocks].sort((left, right) => (
		left.ticks < right.ticks ? -1 : left.ticks > right.ticks ? 1 : 0
	));
	const origin = ordered[0]!.ticks;
	const last = ordered.at(-1)!;
	const declaredDurationNs = last.durationTicks !== null
		? last.durationTicks * state.timecodeScale
		: state.videoDefaultDurationNs;
	const finalDurationNs = declaredDurationNs ?? (last.ticks - (ordered.at(-2)?.ticks ?? last.ticks)) * state.timecodeScale;
	if (finalDurationNs <= 0n) return null;
	// Track default durations are in nanoseconds, even when block timestamps use milliseconds.
	const tickNs = NANOSECONDS_PER_SECOND % state.timecodeScale === 0n
		&& finalDurationNs % state.timecodeScale === 0n ? state.timecodeScale : 1n;
	const ticksPerTimecode = state.timecodeScale / tickNs;
	const presentationTicks = ordered.map((block) => (block.ticks - origin) * ticksPerTimecode);
	for (let index = 1; index < presentationTicks.length; index += 1) {
		if (presentationTicks[index]! <= presentationTicks[index - 1]!) return null;
	}
	return Object.freeze({
		timescale: Number(NANOSECONDS_PER_SECOND / tickNs),
		ticksPerTimecode,
		originTimecode: origin,
		hasDeclaredPictureTiming: declaredDurationNs !== null && !state.needsDecoderTiming,
		needsDecoderTiming: state.needsDecoderTiming,
		presentationTicks: Object.freeze(presentationTicks),
		finalFrameDurationTicks: finalDurationNs / tickNs,
	});
}

async function scan(
	reader: VideoTimingDemuxReader,
	start: number,
	end: number,
	state: ScanState,
	signal: AbortSignal | undefined,
): Promise<boolean> {
	let offset = start;
	while (offset < end) {
		throwIfAborted(signal);
		const element = await readElementHeader(reader, offset, end);
		// A header that cannot be parsed at all is the end of what this element
		// holds; one that names a body the source does not contain throws instead.
		if (element === null) return true;
		if (!await readElement(reader, element, state, signal)) return false;
		if (element.unknownSize) {
			// The rest of the source is this element's content, so the same forward
			// scan continues through it rather than resuming beside it.
			return scan(reader, element.body, end, state, signal);
		}
		offset = element.end;
	}
	return true;
}

async function readElement(
	reader: VideoTimingDemuxReader,
	element: Element,
	state: ScanState,
	signal: AbortSignal | undefined,
): Promise<boolean> {
	if (CONTAINERS.has(element.id)) {
		const blockIndex = element.id === ELEMENT.blockGroup ? state.blocks.length : -1;
		if (element.id === ELEMENT.trackEntry) {
			state.pendingTrackNumber = null;
			state.pendingTrackType = null;
			state.pendingDefaultDurationNs = null;
			state.pendingTrackClockAdjustment = false;
		}
		if (element.id === ELEMENT.cluster) {
			state.clusterFirstBlock = state.blocks.length;
			state.clusterTimecode = 0n;
		}
		if (element.id === ELEMENT.blockGroup) state.pendingBlockDuration = null;
		if (element.unknownSize) return true;
		if (!await scan(reader, element.body, element.end, state, signal)) return false;
		if (element.id === ELEMENT.blockGroup) {
			if (state.pendingBlockDuration !== null && state.blocks.length === blockIndex + 1) {
				const block = state.blocks[blockIndex]!;
				state.blocks[blockIndex] = Object.freeze({ ...block, durationTicks: state.pendingBlockDuration });
			}
			state.pendingBlockDuration = null;
		}
		if (element.id === ELEMENT.trackEntry && state.videoTrackNumber === null
			&& state.pendingTrackType === TRACK_TYPE_VIDEO && state.pendingTrackNumber !== null) {
			state.videoTrackNumber = state.pendingTrackNumber;
			state.videoDefaultDurationNs = state.pendingDefaultDurationNs;
			state.needsDecoderTiming ||= state.pendingTrackClockAdjustment;
		}
		return true;
	}
	if (element.id === ELEMENT.simpleBlock || element.id === ELEMENT.block) {
		return readBlock(reader, element, state);
	}
	const length = element.end - element.body;
	if (length > MAXIMUM_LEAF_BYTES) return true;
	const bytes = element.prefix.length >= length ? element.prefix.subarray(0, length)
		: await reader.read(element.body, length);
	const value = bigEndianUnsigned(bytes, 0, bytes.byteLength);
	if (element.id === ELEMENT.timecodeScale) state.timecodeScale = value;
	else if (element.id === ELEMENT.trackNumber) state.pendingTrackNumber = value;
	else if (element.id === ELEMENT.trackType) state.pendingTrackType = value;
	else if (element.id === ELEMENT.defaultDuration) state.pendingDefaultDurationNs = value;
	else if (element.id === ELEMENT.clusterTimecode) {
		const shift = value - state.clusterTimecode;
		for (let index = state.clusterFirstBlock; index < state.blocks.length; index += 1) {
			const block = state.blocks[index]!;
			state.blocks[index] = Object.freeze({ ...block, ticks: block.ticks + shift });
		}
		state.clusterTimecode = value;
	}
	else if (element.id === ELEMENT.blockDuration) state.pendingBlockDuration = value;
	else if (TRACK_CLOCK_ADJUSTMENTS.has(element.id)) {
		// TrackTimestampScale stores a float. CodecDelay and TrackOffset store integers.
		const isDefault = element.id === 0x2331_4f
			? (length === 4 && value === 0x3f80_0000n) || (length === 8 && value === 0x3ff0_0000_0000_0000n)
			: value === 0n;
		state.pendingTrackClockAdjustment ||= !isDefault;
	}
	return true;
}

async function readBlock(
	reader: VideoTimingDemuxReader,
	element: Element,
	state: ScanState,
): Promise<boolean> {
	if (state.videoTrackNumber === null) return false;
	const length = Math.min(BLOCK_HEADER_BYTES, element.end - element.body);
	const header = element.prefix.length >= length ? element.prefix.subarray(0, length)
		: await reader.readAtMost(element.body, length);
	const track = readVariableInteger(header, 0, false);
	if (track === null || track.length + 2 > header.byteLength) return true;
	if (track.value !== state.videoTrackNumber) return true;
	const flags = header[track.length + 2];
	// An invisible or laced block does not establish one presented picture.
	if (flags === undefined || (flags & 0x0e) !== 0) state.needsDecoderTiming = true;
	const raw = Number(bigEndianUnsigned(header, track.length, track.length + 2));
	// The block timecode is a signed 16-bit offset from its cluster's base.
	const relative = BigInt(raw >= 0x8000 ? raw - 0x1_0000 : raw);
	if (state.blocks.length >= VIDEO_TIMING_ASSET_MAXIMUM_FRAMES) return false;
	state.blocks.push(Object.freeze({
		ticks: state.clusterTimecode + relative,
		durationTicks: null,
	}));
	return true;
}

async function readElementHeader(
	reader: VideoTimingDemuxReader,
	offset: number,
	end: number,
): Promise<Element | null> {
	const header = await reader.readAtMost(offset, Math.min(HEADER_BYTES, end - offset));
	const id = readVariableInteger(header, 0, true);
	if (id === null) return null;
	const size = readVariableInteger(header, id.length, false);
	if (size === null) return null;
	const body = offset + id.length + size.length;
	const unknownSize = size.value === unknownSizeValue(size.length);
	if (unknownSize) return { id: Number(id.value), body, end, unknownSize, prefix: header.subarray(body - offset) };
	const declaredEnd = body + Number(size.value);
	if (!Number.isSafeInteger(declaredEnd) || declaredEnd < body) return null;
	// The header read fine and states a body that runs past what is there: the
	// source was cut inside this element, so the blocks read so far are an
	// incomplete index rather than a shorter complete one.
	if (declaredEnd > end) {
		throw new RangeError('The video container ended inside a structure it declared.');
	}
	return { id: Number(id.value), body, end: declaredEnd, unknownSize,
		prefix: header.subarray(body - offset, Math.min(header.byteLength, declaredEnd - offset)) };
}

/**
 * Read one EBML variable-length integer. The leading one-bit states the width;
 * an identifier keeps that marker because the marker is part of its value, while
 * a size strips it.
 */
function readVariableInteger(
	bytes: Uint8Array,
	offset: number,
	keepMarker: boolean,
): Readonly<{ value: bigint; length: number }> | null {
	const first = bytes[offset];
	if (first === undefined || first === 0) return null;
	let length = 1;
	while (length <= 8 && (first & 0x80 >> length - 1) === 0) length += 1;
	if (length > 8 || offset + length > bytes.byteLength) return null;
	let value = BigInt(keepMarker ? first : first & 0xff >> length);
	for (let index = 1; index < length; index += 1) {
		value = value << 8n | BigInt(bytes[offset + index]!);
	}
	return { value, length };
}

function unknownSizeValue(length: number): bigint {
	return (1n << BigInt(length * 7)) - 1n;
}

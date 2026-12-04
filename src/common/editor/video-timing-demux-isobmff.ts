/* SPDX-License-Identifier: AGPL-3.0-only */

/**
 * Exact video frame timing read from an ISO base media file (MP4, M4V, MOV).
 *
 * The sample tables carry the timing directly: `mdhd` names the media timescale
 * every value below is counted in, `stts` gives each sample's decode duration,
 * and `ctts` gives the composition offset that reorders coded frames into the
 * order they are presented in. Nothing here decodes a frame — the integers the
 * container already states are the answer.
 * In fragmented MP4, `tfdt`, `tfhd`, and `trun` supply the same timing with
 * per-track defaults from `trex`. An initial sample table and later fragments
 * can belong to the same track.
 *
 * The track's `edts/elst` then states which part of that media is presented and
 * when. A stream-copy trim leaves the samples it skipped in `mdat` and says so
 * only here, and an initial empty edit delays the whole track; a media element
 * and FFmpeg both apply the edit, so timing read without it describes a file
 * nobody plays. An edit ending inside its final picture limits how long that
 * picture is shown. A rate change, an opening inside a frame, or more than one
 * presented segment still falls through to another probe.
 */

import {
	bigEndianUnsigned,
	throwIfAborted,
	type VideoTimingDemuxReader,
} from './video-timing-demux-reader.ts';
import { VIDEO_TIMING_ASSET_MAXIMUM_FRAMES } from './video-timing-asset-reference.ts';

import { boundedTimingRuns, readProgressiveIsoSampleTiming } from './video-progressive-iso-timing.ts';

export interface VideoTimingDemuxTrack {
	readonly timescale: number;
	readonly presentationTicks: readonly bigint[];
	readonly finalFrameDurationTicks: bigint;
	readonly compositionShiftTicks?: bigint;
	readonly hasTimecodeTrack?: true;
}

type VideoTimingDemuxOptions = Readonly<{ signal?: AbortSignal; includeCompositionShift?: boolean }>;

interface Box {
	readonly type: string;
	readonly body: number;
	readonly end: number;
}

interface TrackSampleTiming {
	readonly decodeDurations: bigint[];
	readonly composition: bigint[];
	decodeTime: bigint;
}

/** The part of a track's media the edit list presents, in media ticks. */
interface EditWindow {
	/** Ticks an initial empty edit holds before the first frame is presented. */
	readonly shiftTicks: bigint;
	/** Composition time the presented segment opens at, or null for all of it. */
	readonly startTicks: bigint | null;
	/** Composition time the presented segment closes at, or null for all of it. */
	readonly endTicks: bigint | null;
}

/** One `elst` entry, read at whichever width its version states. */
interface Edit {
	readonly movieTicks: bigint;
	readonly mediaTicks: bigint;
	readonly rate: bigint;
}

const MAXIMUM_MOVIE_BOX_BYTES = 64 * 1024 * 1024;
const MAXIMUM_EDIT_INSPECTION_BOXES = 1024;
const MAXIMUM_FIRST_EDIT_BYTES = 28;
const HANDLER_VIDEO = 'vide';
const UNIT_EDIT_RATE = 0x0001_0000n;
const WHOLE_TRACK: EditWindow = Object.freeze({ shiftTicks: 0n, startTicks: null, endTicks: null });

/** Identify a declared leading picture delay before a decoder can rebase it. */
export async function hasLeadingIsobmffVideoEdit(reader: VideoTimingDemuxReader, signal?: AbortSignal): Promise<boolean> {
	let remaining = MAXIMUM_EDIT_INSPECTION_BOXES;
	async function* scan(range: Pick<Box, 'body' | 'end'>): AsyncGenerator<Box> {
		for (let offset = range.body; remaining > 0 && offset + 8 <= range.end;) {
			throwIfAborted(signal);
			remaining--;
			const box = await readRangedBox(reader, offset, range.end);
			if (!box) return;
			yield box;
			offset = box.end;
		}
	}
	async function findIn(range: Pick<Box, 'body' | 'end'>, type: string): Promise<Box | null> {
		for await (const box of scan(range)) if (box.type === type) return box;
		return null;
	}
	const movie = await findIn({ body: 0, end: reader.byteLength }, 'moov');
	if (!movie) return false;
	let video: Box | null = null;
	for await (const track of scan(movie)) {
		if (track.type !== 'trak') continue;
		const media = await findIn(track, 'mdia');
		const handler = media && await findIn(media, 'hdlr');
		if (!handler || handler.end - handler.body < 12
			|| boxType(await reader.read(handler.body + 8, 4), 0) !== HANDLER_VIDEO) continue;
		// Import backends need not select the same track in a multi-picture file.
		if (video) return false;
		video = track;
	}
	const edits = video && await findIn(video, 'edts');
	const list = edits && await findIn(edits, 'elst');
	if (!list) return false;
	const length = list.end - list.body;
	const bytes = await reader.read(list.body, Math.min(length, MAXIMUM_FIRST_EDIT_BYTES));
	const version = bytes[0];
	if ((version !== 0 && version !== 1) || bytes.byteLength < 8) return false;
	const width = version === 1 ? 8 : 4;
	const entries = bigEndianUnsigned(bytes, 4, 8);
	if (entries < 2n || 8n + entries * BigInt(width * 2 + 4) > BigInt(length)) return false;
	const first = readEdit(bytes, 8, width);
	return first.mediaTicks === -1n && first.movieTicks > 0n;
}

/**
 * Read exact presentation timing from the sample tables and movie fragments.
 */
export async function demuxIsobmffVideoTiming(
	reader: VideoTimingDemuxReader,
	options: VideoTimingDemuxOptions = {},
): Promise<VideoTimingDemuxTrack | null> {
	const movie = await findMovieBox(reader, options.signal);
	if (movie === null) return null;
	const bytes = await reader.read(movie.body, movie.end - movie.body);
	throwIfAborted(options.signal);
	const movieTimescale = readHeaderValueAfterDates(bytes, firstChild(bytes, 0, bytes.byteLength, 'mvhd'));
	const extensions = firstChild(bytes, 0, bytes.byteLength, 'mvex');
	const tracks = [...children(bytes, 0, bytes.byteLength, 'trak')];
	const hasTimecodeTrack = tracks.some(trak => {
		const handler = find(bytes, trak, ['mdia', 'hdlr']);
		return handler !== null && handler.end - handler.body >= 12 && boxType(bytes, handler.body + 8) === 'tmcd';
	});
	for (const trak of tracks) {
		const track = await readTrack(bytes, trak, movieTimescale, extensions, reader, movie.end, options);
		if (track !== null) return hasTimecodeTrack ? Object.freeze({ ...track, hasTimecodeTrack: true as const }) : track;
	}
	return null;
}

async function findMovieBox(
	reader: VideoTimingDemuxReader,
	signal: AbortSignal | undefined,
): Promise<Box | null> {
	let offset = 0;
	while (offset + 8 <= reader.byteLength) {
		throwIfAborted(signal);
		const box = await readRangedBox(reader, offset, reader.byteLength);
		if (!box) return null;
		// A movie box larger than this is not an index a timing probe should hold.
		if (box.type === 'moov') return box.end - box.body > MAXIMUM_MOVIE_BOX_BYTES ? null : box;
		offset = box.end;
	}
	return null;
}

async function readRangedBox(reader: VideoTimingDemuxReader, offset: number, end: number): Promise<Box | null> {
	if (offset + 8 > end) return null;
	const header = await reader.read(offset, Math.min(16, end - offset));
	const type = boxType(header, 4);
	let size = Number(bigEndianUnsigned(header, 0, 4));
	let body = offset + 8;
	if (size === 1) {
		if (header.byteLength < 16) return null;
		size = Number(bigEndianUnsigned(header, 8, 16));
		body = offset + 16;
	} else if (size === 0) size = end - offset;
	if (!Number.isSafeInteger(size) || size < body - offset || offset + size > end) return null;
	return { type, body, end: offset + size };
}

async function readTrack(
	bytes: Uint8Array,
	trak: Box,
	movieTimescale: number | null,
	extensions: Box | null,
	reader: VideoTimingDemuxReader,
	fragmentStart: number,
	options: VideoTimingDemuxOptions,
): Promise<VideoTimingDemuxTrack | null> {
	const handler = find(bytes, trak, ['mdia', 'hdlr']);
	if (handler === null || handler.end - handler.body < 12
		|| boxType(bytes, handler.body + 8) !== HANDLER_VIDEO) return null;
	const timescale = readHeaderValueAfterDates(bytes, find(bytes, trak, ['mdia', 'mdhd']));
	if (timescale === null) return null;
	const edit = readEditWindow(bytes, trak, movieTimescale, timescale);
	if (edit === null) return null;

	const compositionBox = find(bytes, trak, ['mdia', 'minf', 'stbl', 'ctts']);
	const timeBox = find(bytes, trak, ['mdia', 'minf', 'stbl', 'stts']);
	if (!extensions && !compositionBox) {
		const id = readHeaderValueAfterDates(bytes, find(bytes, trak, ['tkhd']));
		const sizeBox = find(bytes, trak, ['mdia', 'minf', 'stbl', 'stsz']);
		const sampleCount = sizeBox && sizeBox.end - sizeBox.body >= 12
			? Number(bigEndianUnsigned(bytes, sizeBox.body + 8, sizeBox.body + 12)) : 0;
		if (id !== null && timeBox && boundedTimingRuns(bytes.subarray(timeBox.body, timeBox.end), sampleCount)) {
			const timing = await readProgressiveIsoSampleTiming(reader, {
				trackId: id, timescale, sampleCount, mediaStart: edit.startTicks ?? 0n, leadingDelay: edit.shiftTicks,
			}, options.signal).catch(() => null);
			throwIfAborted(options.signal);
			if (timing) return resolvePresentation(timescale, edit, timing.durations, timing.composition);
		}
	}

	const decodeDurations = readTimeToSample(bytes, timeBox);
	if (decodeDurations === null) return null;
	const compositionOffsets = readCompositionOffsets(
		bytes, compositionBox, decodeDurations.length,
	);
	if (compositionOffsets === null) return null;

	const composition: bigint[] = [];
	let decodeTime = 0n;
	for (const [index, duration] of decodeDurations.entries()) {
		composition.push(decodeTime + (compositionOffsets[index] ?? 0n));
		decodeTime += duration;
	}
	if (extensions !== null) {
		const trackId = readHeaderValueAfterDates(bytes, find(bytes, trak, ['tkhd']));
		if (trackId === null) return null;
		const defaultDuration = readFragmentDefaults(bytes, extensions, trackId);
		if (defaultDuration !== null && !await readFragments(reader, fragmentStart, trackId, defaultDuration, {
			decodeDurations, composition, decodeTime,
		}, options.signal)) return null;
	}
	const timing = resolvePresentation(timescale, edit, decodeDurations, composition);
	if (!timing || extensions !== null || !options.includeCompositionShift) return timing;
	// A generated progressive view has no cslg atom. Its signed ctts offsets establish the shift.
	const minimum = compositionOffsets.reduce((lowest, current) => current < lowest ? current : lowest, 0n);
	return minimum < 0n ? Object.freeze({ ...timing, compositionShiftTicks: -minimum }) : timing;
}

function resolvePresentation(
	timescale: number,
	edit: EditWindow,
	decodeDurations: readonly bigint[],
	composition: readonly bigint[],
): VideoTimingDemuxTrack | null {
	if (composition.length === 0) return null;
	const order = composition.map((_value, index) => index)
		.sort((left, right) => compare(composition[left]!, composition[right]!));
	// An edit opening at or before the first coded picture trims nothing, so the
	// earliest composition time stays the origin exactly as it does with no edit.
	const coded = composition[order[0]!]!;
	const start = edit.startTicks !== null && edit.startTicks > coded ? edit.startTicks : null;
	const origin = start ?? coded;
	const presented = start === null && edit.endTicks === null ? order : order.filter((index) => (
		composition[index]! >= origin && (edit.endTicks === null || composition[index]! < edit.endTicks)
	));
	if (presented.length === 0) return null;
	// A partial opening picture does not have an unambiguous presentation start.
	if (start !== null && composition[presented[0]!]! !== start) return null;
	const presentationTicks = presented.map((index) => composition[index]! - origin + edit.shiftTicks);
	for (let index = 1; index < presentationTicks.length; index += 1) {
		if (presentationTicks[index]! <= presentationTicks[index - 1]!) return null;
	}
	// The frame presented last owns the final duration, bounded by the edit end.
	const last = presented.at(-1)!;
	const codedDuration = decodeDurations[last]!;
	const untilEditEnd = edit.endTicks === null ? codedDuration : edit.endTicks - composition[last]!;
	const finalFrameDurationTicks = untilEditEnd < codedDuration ? untilEditEnd : codedDuration;
	if (finalFrameDurationTicks <= 0n) return null;
	return Object.freeze({
		timescale,
		presentationTicks: Object.freeze(presentationTicks),
		finalFrameDurationTicks,
	});
}

function readFragmentDefaults(bytes: Uint8Array, extensions: Box, trackId: number): bigint | null {
	for (const { body, end } of children(bytes, extensions.body, extensions.end, 'trex')) {
		if (end - body >= 24 && bytes[body] === 0 && Number(bigEndianUnsigned(bytes, body + 4, body + 8)) === trackId) {
			return bigEndianUnsigned(bytes, body + 12, body + 16);
		}
	}
	return null;
}

async function readFragments(
	reader: VideoTimingDemuxReader,
	offset: number,
	trackId: number,
	defaultDuration: bigint,
	timing: TrackSampleTiming,
	signal: AbortSignal | undefined,
): Promise<boolean> {
	while (offset < reader.byteLength) {
		throwIfAborted(signal);
		const box = await readRangedBox(reader, offset, reader.byteLength);
		if (!box) return false;
		offset = box.end;
		if (box.type !== 'moof') continue;
		const size = box.end - box.body;
		if (size > MAXIMUM_MOVIE_BOX_BYTES) return false;
		const fragment = await reader.read(box.body, size);
		throwIfAborted(signal);
		for (const traf of children(fragment, 0, size, 'traf')) {
			if (!readTrackFragment(fragment, traf, trackId, defaultDuration, timing)) return false;
		}
	}
	return true;
}

function readTrackFragment(
	bytes: Uint8Array,
	traf: Box,
	trackId: number,
	defaultDuration: bigint,
	timing: TrackSampleTiming,
): boolean {
	const header = find(bytes, traf, ['tfhd']);
	if (header === null || header.end - header.body < 8 || bytes[header.body] !== 0) return false;
	if (Number(bigEndianUnsigned(bytes, header.body + 4, header.body + 8)) !== trackId) return true;
	const flags = Number(bigEndianUnsigned(bytes, header.body + 1, header.body + 4));
	// The default duration follows the optional base offset and sample description.
	const durationOffset = header.body + 8 + (flags & 0x01 ? 8 : 0) + (flags & 0x02 ? 4 : 0);
	const headerEnd = durationOffset + (flags & 0x08 ? 4 : 0) + (flags & 0x10 ? 4 : 0) + (flags & 0x20 ? 4 : 0);
	if (headerEnd > header.end) return false;
	const duration = flags & 0x08 ? bigEndianUnsigned(bytes, durationOffset, durationOffset + 4) : defaultDuration;
	const decode = find(bytes, traf, ['tfdt']);
	if (decode !== null) {
		const version = bytes[decode.body];
		if (version !== 0 && version !== 1) return false;
		const width = version === 1 ? 8 : 4;
		if (decode.body + 4 + width > decode.end) return false;
		timing.decodeTime = bigEndianUnsigned(bytes, decode.body + 4, decode.body + 4 + width);
	}
	for (const run of children(bytes, traf.body, traf.end, 'trun')) {
		if (!readTrackRun(bytes, run, duration, timing)) return false;
	}
	return true;
}

function readTrackRun(bytes: Uint8Array, run: Box, defaultDuration: bigint, timing: TrackSampleTiming): boolean {
	const version = bytes[run.body];
	if (run.end - run.body < 8 || (version !== 0 && version !== 1)) return false;
	const flags = Number(bigEndianUnsigned(bytes, run.body + 1, run.body + 4));
	const count = Number(bigEndianUnsigned(bytes, run.body + 4, run.body + 8));
	let sample = run.body + 8 + (flags & 0x01 ? 4 : 0) + (flags & 0x04 ? 4 : 0);
	const durationWidth = flags & 0x0100 ? 4 : 0;
	const offsetWidth = flags & 0x0800 ? 4 : 0;
	const stride = durationWidth + (flags & 0x0200 ? 4 : 0) + (flags & 0x0400 ? 4 : 0) + offsetWidth;
	if (sample + count * stride > run.end || timing.composition.length + count > VIDEO_TIMING_ASSET_MAXIMUM_FRAMES) {
		return false;
	}
	for (let index = 0; index < count; index += 1, sample += stride) {
		const duration = durationWidth ? bigEndianUnsigned(bytes, sample, sample + durationWidth) : defaultDuration;
		if (duration <= 0n) return false;
		const rawOffset = offsetWidth ? bigEndianUnsigned(bytes, sample + stride - offsetWidth, sample + stride) : 0n;
		const offset = version === 1 && rawOffset >= 0x8000_0000n ? rawOffset - 0x1_0000_0000n : rawOffset;
		timing.composition.push(timing.decodeTime + offset);
		timing.decodeDurations.push(duration);
		timing.decodeTime += duration;
	}
	return true;
}

/**
 * The window `edts/elst` presents, in the track's own media ticks, or null when
 * the edit list is a shape this cannot apply exactly. A track with no edit list
 * presents all of its media, which is what `WHOLE_TRACK` states.
 */
function readEditWindow(
	bytes: Uint8Array,
	trak: Box,
	movieTimescale: number | null,
	mediaTimescale: number,
): EditWindow | null {
	const list = find(bytes, trak, ['edts', 'elst']);
	if (list === null) return WHOLE_TRACK;
	const entries = readEditEntries(bytes, list);
	if (entries === null) return null;
	const [first, second] = entries;
	if (first === undefined) return WHOLE_TRACK;
	// A leading empty edit is a delay; anything else with two entries is more than
	// one presented segment, which is a timeline these sample tables do not carry.
	const empty = first.mediaTicks < 0n;
	if (empty ? first.mediaTicks !== -1n : second !== undefined) return null;
	const segment = empty ? second : first;
	if (!segment || segment.mediaTicks < 0n || segment.rate !== UNIT_EDIT_RATE) return null;
	const shiftTicks = empty ? toMediaTicks(first.movieTicks, mediaTimescale, movieTimescale) : 0n;
	const spanTicks = toMediaTicks(segment.movieTicks, mediaTimescale, movieTimescale);
	if (shiftTicks === null || spanTicks === null) return null;
	return Object.freeze({
		shiftTicks,
		startTicks: segment.mediaTicks,
		endTicks: spanTicks === 0n ? null : segment.mediaTicks + spanTicks,
	});
}

function readEditEntries(bytes: Uint8Array, list: Pick<Box, 'body' | 'end'>): readonly Edit[] | null {
	if (list.end - list.body < 8) return null;
	const version = bytes[list.body];
	if (version !== 0 && version !== 1) return null;
	const width = version === 1 ? 8 : 4;
	const entryBytes = width * 2 + 4;
	const count = Number(bigEndianUnsigned(bytes, list.body + 4, list.body + 8));
	if (count > 2 || list.body + 8 + count * entryBytes > list.end) return null;
	return Array.from({ length: count }, (_, index) => readEdit(bytes, list.body + 8 + index * entryBytes, width));
}

function readEdit(bytes: Uint8Array, offset: number, width: number): Edit {
	// `media_time` is signed, which is how a file states an empty edit as -1.
	const raw = bigEndianUnsigned(bytes, offset + width, offset + width * 2);
	const limit = 1n << BigInt(width * 8);
	return {
		movieTicks: bigEndianUnsigned(bytes, offset, offset + width),
		mediaTicks: raw >= limit >> 1n ? raw - limit : raw,
		rate: bigEndianUnsigned(bytes, offset + width * 2, offset + width * 2 + 4),
	};
}

/**
 * Restate a duration the movie header counts in the track's media ticks, or null
 * when there is a duration to convert and no readable movie timescale to do it.
 */
function toMediaTicks(
	movieTicks: bigint,
	mediaTimescale: number,
	movieTimescale: number | null,
): bigint | null {
	if (movieTicks <= 0n) return 0n;
	if (movieTimescale === null) return null;
	const divisor = BigInt(movieTimescale);
	return (movieTicks * BigInt(mediaTimescale) + divisor / 2n) / divisor;
}

/** The timescale in `mvhd` or `mdhd`, or the track ID in `tkhd`. */
function readHeaderValueAfterDates(bytes: Uint8Array, header: Box | null): number | null {
	if (header === null || header.end - header.body < 4) return null;
	const version = bytes[header.body];
	if (version !== 0 && version !== 1) return null;
	const offset = header.body + (version === 1 ? 20 : 12);
	if (offset + 4 > header.end) return null;
	const value = Number(bigEndianUnsigned(bytes, offset, offset + 4));
	return value > 0 ? value : null;
}

function readTimeToSample(bytes: Uint8Array, box: Box | null): bigint[] | null {
	if (box === null || box.end - box.body < 8) return null;
	const entries = Number(bigEndianUnsigned(bytes, box.body + 4, box.body + 8));
	if (!Number.isSafeInteger(entries) || box.body + 8 + entries * 8 > box.end) return null;
	const durations: bigint[] = [];
	for (let entry = 0; entry < entries; entry += 1) {
		const offset = box.body + 8 + entry * 8;
		const count = Number(bigEndianUnsigned(bytes, offset, offset + 4));
		const duration = bigEndianUnsigned(bytes, offset + 4, offset + 8);
		if (!Number.isSafeInteger(count) || count < 0
			|| durations.length + count > VIDEO_TIMING_ASSET_MAXIMUM_FRAMES) return null;
		for (let sample = 0; sample < count; sample += 1) durations.push(duration);
	}
	return durations;
}

function readCompositionOffsets(
	bytes: Uint8Array,
	box: Box | null,
	sampleCount: number,
): bigint[] | null {
	if (box === null) return [];
	if (box.end - box.body < 8) return null;
	const version = bytes[box.body];
	if (version !== 0 && version !== 1) return null;
	const entries = Number(bigEndianUnsigned(bytes, box.body + 4, box.body + 8));
	if (!Number.isSafeInteger(entries) || box.body + 8 + entries * 8 > box.end) return null;
	const offsets: bigint[] = [];
	for (let entry = 0; entry < entries; entry += 1) {
		const offset = box.body + 8 + entry * 8;
		const count = Number(bigEndianUnsigned(bytes, offset, offset + 4));
		const raw = bigEndianUnsigned(bytes, offset + 4, offset + 8);
		// Version 1 offsets are signed, which is how a file states that a frame is
		// presented before the one it is decoded after.
		const value = version === 1 && raw >= 0x8000_0000n ? raw - 0x1_0000_0000n : raw;
		if (!Number.isSafeInteger(count) || count < 0 || offsets.length + count > sampleCount) return null;
		for (let sample = 0; sample < count; sample += 1) offsets.push(value);
	}
	return offsets;
}

function* children(bytes: Uint8Array, start: number, end: number, type?: string): Generator<Box> {
	let offset = start;
	while (offset + 8 <= end) {
		let size = Number(bigEndianUnsigned(bytes, offset, offset + 4));
		let body = offset + 8;
		if (size === 1) {
			if (offset + 16 > end) return;
			size = Number(bigEndianUnsigned(bytes, offset + 8, offset + 16));
			body = offset + 16;
		} else if (size === 0) size = end - offset;
		if (!Number.isSafeInteger(size) || size < body - offset || offset + size > end) return;
		const boxTypeName = boxType(bytes, offset + 4);
		if (type === undefined || boxTypeName === type) {
			yield { type: boxTypeName, body, end: offset + size };
		}
		offset += size;
	}
}

function find(bytes: Uint8Array, box: Box, path: readonly string[]): Box | null {
	let current: Box | null = box;
	for (const type of path) {
		if (current === null) return null;
		current = firstChild(bytes, current.body, current.end, type);
	}
	return current;
}

function firstChild(bytes: Uint8Array, start: number, end: number, type: string): Box | null {
	for (const child of children(bytes, start, end, type)) return child;
	return null;
}

function boxType(bytes: Uint8Array, offset: number): string {
	if (offset + 4 > bytes.byteLength) return '';
	return String.fromCharCode(
		bytes[offset]!, bytes[offset + 1]!, bytes[offset + 2]!, bytes[offset + 3]!,
	);
}

function compare(left: bigint, right: bigint): number {
	return left < right ? -1 : left > right ? 1 : 0;
}

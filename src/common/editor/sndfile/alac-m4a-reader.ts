/* SPDX-License-Identifier: AGPL-3.0-only */

import { raceAbortableRead } from '../../foundation/abort-race.ts';
import { createIsoBoxReader, type IsoBox } from '../iso-box-reader.ts';
import {
	alacConfiguration, alacLastPacketFrames, invalidAlac, MAX_ALAC_PACKETS, validateAlacPacketSize,
	type AlacConfiguration, type AlacPacketRange, type AlacPackets,
} from './alac-packets.ts';

interface PresentedFrames { readonly start: number; readonly length: number }
export interface AlacM4a extends AlacPackets { readonly presentation: PresentedFrames }
type BoxReader = ReturnType<typeof createIsoBoxReader>;
const MAXIMUM_TABLE_BYTES = MAX_ALAC_PACKETS * 8 + 8;

export async function readAlacM4a(file: Blob, signal?: AbortSignal): Promise<AlacM4a | null> {
	const reader = createIsoBoxReader(file, signal);
	const roots = await reader.boxes(0, file.size, 'moov').catch((error: unknown) => {
		signal?.throwIfAborted();
		if (!(error instanceof RangeError)) throw error;
		return [];
	});
	const movie = roots.at(-1);
	if (roots[0]?.type !== 'ftyp' || movie?.type !== 'moov') return null;
	const fields = await reader.boxes(movie.start, movie.end);
	for (const track of fields.filter(box => box.type === 'trak')) {
		const trackFields = await reader.boxes(track.start, track.end);
		const media = trackFields.find(box => box.type === 'mdia');
		if (!media) continue;
		const mediaFields = await reader.boxes(media.start, media.end);
		const handler = mediaFields.find(box => box.type === 'hdlr');
		if (!handler || (await reader.read(handler.start + 8, 4, handler.end)).getUint32(0) !== 0x736f756e) continue;
		const table = await reader.trackSampleTable(track);
		const description = table.find(box => box.type === 'stsd');
		const configuration = description && await readDescription(file, reader, description, signal);
		// Use the primary audio track and leave other codecs to the ordinary importer.
		if (!configuration) return null;
		if (fields.some(box => box.type === 'mvex') || table.some(box => box.type === 'ctts')) invalidAlac();
		const mediaBoxes = [...roots, ...await reader.boxes(movie.end, file.size)];
		if (mediaBoxes.some(box => box.type === 'moof')) invalidAlac();
		const timescale = await headerTimescale(reader, requiredBox(mediaFields, 'mdhd'));
		const [sizes, timing, map, offsets] = await Promise.all([
			readTable(file, requiredBox(table, 'stsz', 'stz2'), signal),
			readTable(file, requiredBox(table, 'stts'), signal),
			readTable(file, requiredBox(table, 'stsc'), signal),
			readTable(file, requiredBox(table, 'stco', 'co64'), signal),
		]);
		const packetSizes = sampleSizes(sizes, configuration);
		const frameCount = sampleFrames(timing.view, configuration, timescale, packetSizes.length);
		const ranges = sampleRanges(packetSizes, map.view, offsets, mediaBoxes.filter(box => box.type === 'mdat'));
		const presentation = await readPresentation(reader, fields, trackFields, timescale, configuration.sampleRate, frameCount);
		return { configuration, frameCount, packetSizes, ranges, presentation };
	}
	return null;
}

async function readDescription(file: Blob, reader: BoxReader, table: IsoBox, signal?: AbortSignal): Promise<AlacConfiguration | null> {
	const header = await reader.read(table.start, 8, table.end);
	const entries = await reader.boxes(table.start + 8, table.end);
	const entry = entries[0];
	if (entry?.type !== 'alac') return null;
	if (header.getUint32(0) !== 0 || header.getUint32(4) !== 1 || entries.length !== 1) invalidAlac();
	const fields = await reader.read(entry.start, 28, entry.end);
	const version = fields.getUint16(8);
	if (fields.getUint16(6) !== 1 || version > 2) invalidAlac();
	const children = await reader.boxes(entry.start + 28 + (version === 2 ? 36 : version === 1 ? 16 : 0), entry.end);
	const wave = children.find(box => box.type === 'wave');
	const codecBoxes = wave ? await reader.boxes(wave.start, wave.end) : children;
	const cookie = requiredBox(codecBoxes, 'alac');
	if (cookie.end - cookie.start !== 28) invalidAlac();
	const data = await reader.read(cookie.start, 28, cookie.end);
	if (data.getUint32(0) !== 0) invalidAlac();
	const layout = children.find(box => box.type === 'chan') ?? codecBoxes.find(box => box.type === 'chan');
	if (layout && layout.end - layout.offset > 184) invalidAlac();
	const layoutBytes = layout && new Uint8Array(await raceAbortableRead(() => file.slice(layout.offset, layout.end).arrayBuffer(), signal));
	return alacConfiguration(new Uint8Array(data.buffer, 4), layoutBytes);
}

function requiredBox(boxes: readonly IsoBox[], ...types: string[]): IsoBox {
	const matches = boxes.filter(box => types.includes(box.type));
	if (matches.length !== 1) invalidAlac();
	return matches[0]!;
}

async function readTable(file: Blob, box: IsoBox, signal?: AbortSignal) {
	const size = box.end - box.start;
	if (size < 8 || size > MAXIMUM_TABLE_BYTES) invalidAlac();
	const bytes = new Uint8Array(size);
	for (let offset = 0; offset < size;) {
		const length = Math.min(size - offset, 1024 ** 2);
		const start = box.start + offset;
		const data = await raceAbortableRead(() => file.slice(start, start + length).arrayBuffer(), signal);
		if (data.byteLength !== length) invalidAlac();
		bytes.set(new Uint8Array(data), offset);
		offset += length;
	}
	const view = new DataView(bytes.buffer);
	if (view.getUint32(0) !== 0) invalidAlac();
	return { type: box.type, view };
}

type Table = Awaited<ReturnType<typeof readTable>>;

function sampleSizes({ type, view }: Table, configuration: AlacConfiguration): Uint32Array {
	if (view.byteLength < 12) invalidAlac();
	const compact = type === 'stz2';
	const field = view.getUint32(4), count = view.getUint32(8);
	const bits = compact ? field : field ? 0 : 32;
	if (count < 1 || count > MAX_ALAC_PACKETS || compact && ![4, 8, 16].includes(bits)
		|| view.byteLength !== 12 + Math.ceil(count * bits / 8)) invalidAlac();
	const sizes = new Uint32Array(count);
	for (let index = 0; index < count; index++) {
		const byte = 12 + Math.floor(index * bits / 8);
		const size = bits === 0 ? field : bits === 32 ? view.getUint32(byte) : bits === 16 ? view.getUint16(byte)
			: bits === 8 ? view.getUint8(byte) : view.getUint8(byte) >> (index % 2 ? 0 : 4) & 15;
		validateAlacPacketSize(size, configuration);
		sizes[index] = size;
	}
	return sizes;
}

function rowCount(view: DataView, width: number): number {
	const count = view.getUint32(4);
	if (count < 1 || count > MAX_ALAC_PACKETS || view.byteLength !== 8 + width * count) invalidAlac();
	return count;
}

function sampleFrames(view: DataView, configuration: AlacConfiguration, timescale: number, packetCount: number): number {
	const rows = rowCount(view, 8);
	let packets = 0, frames = 0;
	for (let index = 0; index < rows; index++) {
		const offset = 8 + index * 8;
		const count = view.getUint32(offset);
		const duration = view.getUint32(offset + 4) * configuration.sampleRate / timescale;
		packets += count;
		if (count < 1 || packets > packetCount || !Number.isInteger(duration) || duration < 1 || duration > configuration.packetFrames
			|| duration !== configuration.packetFrames && (count !== 1 || packets !== packetCount)) invalidAlac();
		frames += duration * count;
	}
	if (packets !== packetCount) invalidAlac();
	alacLastPacketFrames(frames, packets, configuration.packetFrames);
	return frames;
}

function sampleRanges(sizes: Uint32Array, map: DataView, offsets: Table, media: readonly IsoBox[]): AlacPacketRange[] {
	const width = offsets.type === 'co64' ? 8 : 4;
	const chunks = rowCount(offsets.view, width), mapRows = rowCount(map, 12);
	const ranges: AlacPacketRange[] = [];
	let packet = 0, chunk = 1;
	for (let row = 0; row < mapRows; row++) {
		const offset = 8 + row * 12;
		const next = row + 1 === mapRows ? chunks + 1 : map.getUint32(offset + 12);
		const count = map.getUint32(offset + 4);
		if (map.getUint32(offset) !== chunk || next <= chunk || next > chunks + 1 || count < 1 || map.getUint32(offset + 8) !== 1) invalidAlac();
		for (; chunk < next; chunk++) {
			const position = 8 + (chunk - 1) * width;
			const start = width === 8 ? Number(offsets.view.getBigUint64(position)) : offsets.view.getUint32(position);
			if (!Number.isSafeInteger(start) || packet + count > sizes.length) invalidAlac();
			let end = start;
			for (let n = 0; n < count; n++) end += sizes[packet++]!;
			const previous = ranges.at(-1);
			if (!Number.isSafeInteger(end) || (previous && start < previous.end) || !inMediaData(media, start, end)) invalidAlac();
			if (previous?.end === start) ranges[ranges.length - 1] = { start: previous.start, end };
			else ranges.push({ start, end });
		}
	}
	if (packet !== sizes.length) invalidAlac();
	return ranges;
}

function inMediaData(media: readonly IsoBox[], start: number, end: number): boolean {
	let first = 0, last = media.length;
	while (first < last) {
		const index = Math.floor((first + last) / 2), box = media[index]!;
		if (start < box.start) last = index;
		else if (start >= box.end) first = index + 1;
		else return end <= box.end;
	}
	return false;
}

async function headerTimescale(reader: BoxReader, header: IsoBox): Promise<number> {
	const version = (await reader.read(header.start, 1, header.end)).getUint8(0);
	if (version > 1) invalidAlac();
	const timescale = (await reader.read(header.start + (version ? 20 : 12), 4, header.end)).getUint32(0);
	if (!timescale) invalidAlac();
	return timescale;
}

async function readPresentation(reader: BoxReader, movie: readonly IsoBox[], track: readonly IsoBox[],
	timescale: number, sampleRate: number, frameCount: number): Promise<PresentedFrames> {
	const edits = track.find(box => box.type === 'edts');
	if (!edits) return { start: 0, length: frameCount };
	const list = requiredBox(await reader.boxes(edits.start, edits.end), 'elst');
	const header = await reader.read(list.start, 8, list.end);
	const version = header.getUint8(0), width = version ? 20 : 12;
	if (version > 1 || header.getUint32(4) !== 1 || list.end - list.start !== width + 8) {
		throw new RangeError('This Apple Lossless track requires multiple presentation edits.');
	}
	const row = await reader.read(list.start + 8, width, list.end);
	const start = (version ? Number(row.getBigInt64(8)) : row.getInt32(4)) * sampleRate / timescale;
	const duration = version ? Number(row.getBigUint64(0)) : row.getUint32(0);
	if (!Number.isSafeInteger(start) || start < 0 || start >= frameCount || !Number.isSafeInteger(duration)
		|| duration < 1 || row.getUint32(width - 4) !== 0x10000) invalidAlac();
	const movieScale = await headerTimescale(reader, requiredBox(movie, 'mvhd'));
	const available = frameCount - start, availableTicks = available * movieScale / sampleRate;
	const length = duration === Math.ceil(availableTicks) || duration === Math.round(availableTicks)
		? available : Math.round(duration * sampleRate / movieScale);
	if (!Number.isSafeInteger(length) || length < 1 || length > available) invalidAlac();
	return { start, length };
}

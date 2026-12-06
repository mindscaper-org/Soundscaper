/* SPDX-License-Identifier: AGPL-3.0-only */

import { raceAbortableRead } from '../../foundation/abort-race.ts';
import {
	alacConfiguration, alacLastPacketFrames, dataView, invalidAlac, MAX_ALAC_PACKETS, validateAlacPacketSize,
	type AlacPackets,
} from './alac-packets.ts';

const ALAC = 0x616c6163;
const MAXIMUM_CAF_PACKET_TABLE = 27 + MAX_ALAC_PACKETS * 4;
export const ALAC_CAF_MIME_TYPE = 'audio/x-caf';

/** A bounded CAF header followed by the original, unchanged encoded packet ranges. */
export function alacCafHeader({ configuration, frameCount, packetSizes }: AlacPackets): Uint8Array<ArrayBuffer> {
	const { cookie, channelLayout, packetFrames, bitDepth, sampleRate, channelCount } = configuration;
	const cookieSize = cookie.byteLength + (channelLayout?.byteLength ?? 0);
	const encodedSizes = new Uint8Array(packetSizes.length * 4);
	let dataBytes = 0, tableBytes = 0;
	for (const size of packetSizes) {
		dataBytes += size;
		let shift = size >= 2 ** 21 ? 21 : size >= 2 ** 14 ? 14 : size >= 2 ** 7 ? 7 : 0;
		for (; shift > 0; shift -= 7) encodedSizes[tableBytes++] = (size >> shift & 127) | 128;
		encodedSizes[tableBytes++] = size & 127;
	}
	const finalFrames = alacLastPacketFrames(frameCount, packetSizes.length, packetFrames);
	const packetTable = 64 + cookieSize;
	const data = packetTable + 12 + 24 + tableBytes;
	const header = new Uint8Array(data + 16);
	const view = dataView(header);
	view.setUint32(0, 0x63616666); // caff
	view.setUint16(4, 1);
	writeChunk(view, 8, 0x64657363, 32); // desc
	view.setFloat64(20, sampleRate);
	view.setUint32(28, ALAC);
	view.setUint32(32, [16, 20, 24, 32].indexOf(bitDepth) + 1);
	view.setUint32(40, packetFrames);
	view.setUint32(44, channelCount);
	writeChunk(view, 52, 0x6b756b69, cookieSize); // kuki
	header.set(cookie, 64);
	if (channelLayout) header.set(channelLayout, 64 + cookie.byteLength);
	writeChunk(view, packetTable, 0x70616b74, 24 + tableBytes); // pakt
	view.setBigUint64(packetTable + 12, BigInt(packetSizes.length));
	view.setBigUint64(packetTable + 20, BigInt(frameCount));
	view.setUint32(packetTable + 32, packetFrames - finalFrames);
	header.set(encodedSizes.subarray(0, tableBytes), packetTable + 36);
	writeChunk(view, data, 0x64617461, dataBytes + 4); // data
	return header;
}

export function buildAlacCaf(packets: AlacPackets, file: Blob): Blob {
	return new Blob([alacCafHeader(packets), ...packets.ranges.map(({ start, end }) => file.slice(start, end))], { type: ALAC_CAF_MIME_TYPE });
}

/** The specific CAF profile emitted by the bundled libsndfile encoder. */
export async function readEncodedAlacCaf(file: Blob, signal?: AbortSignal): Promise<AlacPackets> {
	const header = await read(0, 8);
	if (header.getBigUint64(0) !== 0x6361666600010000n) invalidAlac();
	const chunks = new Map<number, { start: number; length: number }>();
	for (let offset = 8; offset < file.size;) {
		if (file.size - offset === 1 && (await read(offset, 1)).getUint8(0) === 0) break;
		if (chunks.size >= 32) invalidAlac();
		const chunk = await read(offset, 12);
		const type = chunk.getUint32(0), length = Number(chunk.getBigUint64(4)), start = offset + 12;
		if (!Number.isSafeInteger(length) || length > file.size - start || chunks.has(type)) invalidAlac();
		chunks.set(type, { start, length });
		offset = start + length;
	}
	const description = chunks.get(0x64657363), cookie = chunks.get(0x6b756b69);
	const table = chunks.get(0x70616b74), data = chunks.get(0x64617461);
	if (description?.length !== 32 || !cookie || ![24, 48].includes(cookie.length) || !table || table.length < 25 || table.length > MAXIMUM_CAF_PACKET_TABLE
		|| !data || data.length < 5) invalidAlac();
	const desc = await read(description.start, description.length);
	const cookieBytes = new Uint8Array((await read(cookie.start, cookie.length)).buffer);
	const configuration = alacConfiguration(cookieBytes.subarray(0, 24), cookie.length > 24 ? cookieBytes.subarray(24) : undefined);
	if (desc.getUint32(8) !== ALAC || desc.getFloat64(0) !== configuration.sampleRate
		|| desc.getUint32(16) !== 0 || desc.getUint32(20) !== configuration.packetFrames
		|| desc.getUint32(24) !== configuration.channelCount || (await read(data.start, 4)).getUint32(0) !== 0) invalidAlac();
	const packetTable = await read(table.start, table.length);
	const count = Number(packetTable.getBigUint64(0)), frameCount = Number(packetTable.getBigUint64(8));
	const final = alacLastPacketFrames(frameCount, count, configuration.packetFrames);
	if (packetTable.getUint32(16) !== 0 || packetTable.getUint32(20) !== configuration.packetFrames - final) invalidAlac();
	const packetSizes = new Uint32Array(count);
	let cursor = 24, total = 0;
	for (let index = 0; index < count; index++) {
		let size = 0;
		for (let word = 0; ; word++) {
			if (word >= 4 || cursor >= table.length) invalidAlac();
			const byte = packetTable.getUint8(cursor++);
			size = size * 128 + (byte & 127);
			if (byte < 128) break;
		}
		validateAlacPacketSize(size, configuration);
		packetSizes[index] = size;
		total += size;
	}
	// libsndfile aligns the CAF packet table after writing its variable-width sizes.
	const padding = new Uint8Array(packetTable.buffer, cursor);
	if (padding.length > 3 || padding.some(byte => byte !== 0) || total !== data.length - 4) invalidAlac();
	return { configuration, frameCount, packetSizes, ranges: [{ start: data.start + 4, end: data.start + data.length }] };

	async function read(start: number, length: number): Promise<DataView<ArrayBuffer>> {
		const bytes = await raceAbortableRead(() => file.slice(start, start + length).arrayBuffer(), signal);
		if (bytes.byteLength !== length) invalidAlac();
		return new DataView(bytes);
	}
}

function writeChunk(view: DataView, offset: number, type: number, length: number): void {
	view.setUint32(offset, type);
	view.setBigUint64(offset + 4, BigInt(length));
}

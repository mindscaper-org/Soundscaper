/* SPDX-License-Identifier: AGPL-3.0-only */

import { readEncodedAlacCaf } from './alac-caf.ts';
import { alacLastPacketFrames, dataView, invalidAlac, type AlacPackets } from './alac-packets.ts';

const identityMatrix = words(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);
const textEncoder = new TextEncoder();

export async function muxAlacM4a(caf: Blob, signal?: AbortSignal): Promise<Blob> {
	const packets = await readEncodedAlacCaf(caf, signal);
	signal?.throwIfAborted();
	const media = packets.ranges[0]!;
	if (packets.frameCount > 0xffff_ffff || media.end - media.start + 8 > 0xffff_ffff) invalidAlac();
	const ftyp = box('ftyp', textEncoder.encode('M4A '), words(0x200), textEncoder.encode('M4A isommp42'));
	const movie = movieBox(packets);
	const mediaHeader = new Uint8Array(8);
	dataView(mediaHeader).setUint32(0, media.end - media.start + 8);
	mediaHeader.set(textEncoder.encode('mdat'), 4);
	// stco is the last child in the movie and its final word is the sole chunk offset.
	dataView(movie).setUint32(movie.byteLength - 4, ftyp.byteLength + movie.byteLength + mediaHeader.byteLength);
	return new Blob([ftyp, movie, mediaHeader, caf.slice(media.start, media.end)], { type: 'audio/mp4' });
}

function movieBox({ configuration, frameCount, packetSizes }: AlacPackets): Uint8Array<ArrayBuffer> {
	const { cookie, channelLayout, channelCount, sampleRate, packetFrames, bitDepth } = configuration;
	const count = packetSizes.length;
	const final = alacLastPacketFrames(frameCount, count, packetFrames);
	const movieHeader = box('mvhd', words(0, 0, 0, sampleRate, frameCount, 0x10000, 0x01000000, 0, 0),
		identityMatrix, new Uint8Array(24), words(2));
	const trackHeader = box('tkhd', words(3, 0, 0, 1, 0, frameCount, 0, 0, 0, 0x01000000),
		identityMatrix, words(0, 0));
	const mediaHeader = box('mdhd', words(0, 0, 0, sampleRate, frameCount, 0x55c40000)); // und
	const handler = box('hdlr', words(0, 0), textEncoder.encode('soun'), new Uint8Array(12), textEncoder.encode('SoundHandler\0'));
	const information = box('smhd', words(0, 0));
	const reference = box('dinf', box('dref', words(0, 1), box('url ', words(1))));
	const sampleEntry = new Uint8Array(28);
	const sampleView = dataView(sampleEntry);
	sampleView.setUint16(6, 1); // The only data reference is this file.
	sampleView.setUint16(16, channelCount);
	sampleView.setUint16(18, bitDepth);
	// The fixed-point field is only 16 bits wide. ALAC carries the full clock in its cookie.
	if (sampleRate <= 65535) sampleView.setUint32(24, sampleRate * 65536);
	const description = box('stsd', words(0, 1), box('alac', sampleEntry, box('alac', words(0), cookie),
		...(channelLayout ? [channelLayout] : [])));
	const timeRuns = final === packetFrames || count === 1 ? words(0, 1, count, final)
		: words(0, 2, count - 1, packetFrames, 1, final);
	const sizes = new Uint8Array(12 + count * 4);
	const sizeView = dataView(sizes);
	sizeView.setUint32(8, count);
	for (const [index, size] of packetSizes.entries()) sizeView.setUint32(12 + index * 4, size);
	const table = box('stbl', description, box('stts', timeRuns), box('stsc', words(0, 1, 1, count, 1)),
		box('stsz', sizes), box('stco', words(0, 1, 0)));
	return box('moov', movieHeader, box('trak', trackHeader, box('mdia', mediaHeader, handler, box('minf', information, reference, table))));
}

function box(type: string, ...parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
	const bytes = new Uint8Array(parts.reduce((size, part) => size + part.byteLength, 8));
	dataView(bytes).setUint32(0, bytes.byteLength);
	bytes.set(textEncoder.encode(type), 4);
	let offset = 8;
	for (const part of parts) {
		bytes.set(part, offset);
		offset += part.byteLength;
	}
	return bytes;
}

function words(...values: number[]): Uint8Array<ArrayBuffer> {
	const bytes = new Uint8Array(values.length * 4);
	const view = dataView(bytes);
	for (const [index, value] of values.entries()) view.setUint32(index * 4, value);
	return bytes;
}

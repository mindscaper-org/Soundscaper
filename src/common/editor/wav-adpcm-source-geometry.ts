/* SPDX-License-Identifier: AGPL-3.0-only */

import { ascii, dataView } from './wav-import-io.ts';

interface WavAdpcmSourceGeometry {
	readonly sampleRate: number;
	readonly channelCount: number;
	readonly frameCount: number;
	readonly decodedFrameCount: number;
}

/** Complete standard MS ADPCM blocks with an authoritative final-block fact count. */
export function inspectWavAdpcmSourceGeometry(bytes: Uint8Array): WavAdpcmSourceGeometry | null {
	return inspectWavAdpcmSourceGeometryFromRanges(bytes.length, (start, end) => bytes.subarray(start, end));
}

/** Inspect the RIFF directory without reading any encoded audio blocks. */
export function inspectWavAdpcmSourceGeometryFromRanges(byteLength: number,
	read: (start: number, end: number) => Uint8Array,
): WavAdpcmSourceGeometry | null {
	if (byteLength < 90) return null;
	const header = read(0, 12);
	if (ascii(header, 0, 4) !== 'RIFF' || ascii(header, 8, 4) !== 'WAVE'
		|| dataView(header).getUint32(4, true) !== byteLength - 8) return null;
	let format: DataView | null = null, frameCount: number | null = null, dataBytes: number | null = null;
	let offset = 12;
	for (let chunks = 0; offset < byteLength; chunks++) {
		if (chunks >= 4096 || offset + 8 > byteLength) return null;
		const chunk = read(offset, offset + 8), id = ascii(chunk, 0, 4);
		const size = dataView(chunk).getUint32(4, true), payload = offset + 8;
		if (payload + size + (size & 1) > byteLength) return null;
		if (id === 'fmt ') {
			if (format !== null || size !== 50) return null;
			format = dataView(read(payload, payload + size));
			if (format.getUint16(0, true) !== 2) return null;
		} else if (id === 'fact') {
			if (frameCount !== null || size !== 4) return null;
			frameCount = dataView(read(payload, payload + size)).getUint32(0, true);
		} else if (id === 'data') {
			if (dataBytes !== null) return null;
			dataBytes = size;
		}
		offset = payload + size + (size & 1);
	}
	if (format === null || !frameCount || !dataBytes) return null;
	const channelCount = format.getUint16(2, true), sampleRate = format.getUint32(4, true);
	const blockAlign = format.getUint16(12, true), samplesPerBlock = format.getUint16(18, true);
	// Writers such as FFmpeg store the configured average byte rate. Blocks and fact give the PCM extent.
	if (channelCount < 1 || channelCount > 2 || sampleRate < 3000 || sampleRate > 384_000
		|| format.getUint16(14, true) !== 4 || format.getUint16(16, true) !== 32 || format.getUint16(20, true) !== 7
		|| blockAlign <= 7 * channelCount || dataBytes % blockAlign !== 0
		|| samplesPerBlock !== (blockAlign - 7 * channelCount) * 2 / channelCount + 2
		|| format.getUint32(8, true) === 0) return null;
	const coefficients = [256, 0, 512, -256, 0, 0, 192, 64, 240, 0, 460, -208, 392, -232];
	const formatView = format;
	if (coefficients.some((coefficient, index) => formatView.getInt16(22 + index * 2, true) !== coefficient)) return null;
	const decodedFrameCount = dataBytes / blockAlign * samplesPerBlock;
	if (frameCount > decodedFrameCount || frameCount <= decodedFrameCount - samplesPerBlock) return null;
	return { sampleRate, channelCount, frameCount, decodedFrameCount };
}

export function wavAdpcmDecodedGeometryMatches(adpcm: WavAdpcmSourceGeometry, sampleRate: number,
	channelCount: number, frameCount: number,
): boolean {
	return sampleRate === adpcm.sampleRate && channelCount === adpcm.channelCount
		&& (frameCount === adpcm.frameCount || frameCount === adpcm.decodedFrameCount);
}

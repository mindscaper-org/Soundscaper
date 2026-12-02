/* SPDX-License-Identifier: AGPL-3.0-only */

import type { WmvAudioGeometry, WmvExportFormat, WmvGeometry } from './wmv-profile.ts';

import { ASF_AUDIO_MEDIA, ASF_FILE_PROPERTIES, ASF_STREAM_PROPERTIES, asfDurationSeconds, asfStreamProperties, readAsfHeader } from '../asf-header.ts';

const VIDEO_MEDIA = 'c0ef19bc4d5bcf11a8fd00805f5c442b';
const WMV1 = 0x31564d57;
const WMV2 = 0x32564d57;

export const WMV_ASF_PREFIX_BYTES = 4096;

type ExpectedWmv = Readonly<{ format: WmvExportFormat; frameCount?: number }>
	& Partial<WmvAudioGeometry & WmvGeometry>;

/** Verify the finalized ASF extent, packet count, codecs, and emitted stream geometry. */
export function validateWmvAsf(bytes: Uint8Array, size: number, expected: ExpectedWmv): void {
	const header = readAsfHeader(bytes, size, WMV_ASF_PREFIX_BYTES - 50, 16);
	const { view } = header;
	if (header.count < 4) invalid();
	let file = false, picture = false, audio = false;
	const streamIds = new Set<number>();
	for (const object of header.objects) {
		if (object.kind === ASF_FILE_PROPERTIES) {
			if (file) invalid();
			validateDuration(asfDurationSeconds(header, object, true), expected);
			file = true;
		} else if (object.kind === ASF_STREAM_PROPERTIES) {
			const { media, start, typeBytes, encrypted, id } = asfStreamProperties(view, object);
			if (encrypted || streamIds.has(id)) invalid();
			streamIds.add(id);
			if (media === VIDEO_MEDIA && !picture) {
				if (typeBytes < 51 || view.getUint32(start + 27, true) !== (expected.format === 'wmv7' ? WMV1 : WMV2)
					|| !dimensionMatches(view.getUint32(start, true), view.getUint32(start + 15, true), expected.width)
					|| !dimensionMatches(view.getUint32(start + 4, true), view.getUint32(start + 19, true), expected.height)) invalid();
				picture = true;
			} else if (media === ASF_AUDIO_MEDIA && !audio) {
				if (typeBytes < 18 || view.getUint16(start, true) !== 0x161) invalid();
				const channels = view.getUint16(start + 2, true);
				const rate = view.getUint32(start + 4, true);
				if ((channels !== 1 && channels !== 2) || (rate !== 44_100 && rate !== 48_000)
					|| (expected.channelCount !== undefined && expected.channelCount !== channels)
					|| (expected.sampleRate !== undefined && expected.sampleRate !== rate)) invalid();
				audio = true;
			} else invalid();
		}
	}
	if (!file || !picture || (expected.channelCount !== undefined && audio !== (expected.channelCount > 0))) invalid();
}

function validateDuration(actualSeconds: number, expected: ExpectedWmv): void {
	if (expected.frameCount !== undefined && expected.frameRate) {
		const expectedSeconds = expected.frameCount * expected.frameRate.den / expected.frameRate.num;
		// ASF rounds to milliseconds. WMA audio may also end on the next overlap boundary.
		if (Math.abs(actualSeconds - expectedSeconds) > (expected.channelCount ? 0.1 : 0.002)) invalid();
	}
}

function dimensionMatches(container: number, bitmap: number, expected?: number): boolean {
	return container > 0 && container % 2 === 0 && bitmap === container && (expected === undefined || container === expected);
}

function invalid(): never {
	throw new Error('The WMV export is not a finalized ASF file with the requested streams.');
}

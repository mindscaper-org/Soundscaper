/* SPDX-License-Identifier: AGPL-3.0-only */

import { applyPreparedManagedSdrGradeStackLinearChannelsV1, type PreparedManagedSdrGradeStackV1 } from './video-color-management-v27.ts';

/** Straight linear working channels stay normalized floats until final encoding. */
export interface UnifiedExactLinearSourceFrame {
	readonly width: number;
	readonly height: number;
	readonly pixels: Float32Array<ArrayBuffer>;
}

const opacityByByte = Float32Array.from({ length: 256 }, (_, byte) => byte / 255);
const ungradedBytePalettes = new Map<number, Float32Array>();
const nativeArrayIterator = Array.prototype[Symbol.iterator];

export function gradeUnifiedExactLinearSourceFrame(
	prepared: PreparedManagedSdrGradeStackV1,
	frame: Readonly<{ width: number; height: number; pixels: Uint8Array | Float32Array }>,
	signal?: AbortSignal,
): UnifiedExactLinearSourceFrame {
	const pixels = new Float32Array(frame.pixels.length);
	const scale = frame.pixels instanceof Uint8Array ? 255 : 1;
	const palette = scale === 255 && prepared.grades.length === 0 && frame.pixels.length >= 1024
		? ungradedBytePalette(prepared) : null;
	if (palette) {
		const source: unknown = Object.getOwnPropertyDescriptor(frame, 'pixels')?.value;
		const width: unknown = Object.getOwnPropertyDescriptor(frame, 'width')?.value;
		if (source instanceof Uint8Array && typeof width === 'number' && Number.isSafeInteger(width)
			&& width > 0 && pixels.length % (width * 4) === 0 && source.length === pixels.length) {
			const rowLength = width * 4;
			for (let start = 0; start < pixels.length; start += rowLength) {
				throwIfGradingAborted(signal);
				const end = start + rowLength;
				for (let offset = start; offset < end; offset += 4) {
					pixels[offset] = palette[source[offset]!]!;
					pixels[offset + 1] = palette[source[offset + 1]!]!;
					pixels[offset + 2] = palette[source[offset + 2]!]!;
					pixels[offset + 3] = opacityByByte[source[offset + 3]!]!;
				}
			}
			return Object.freeze({ width, height: frame.height, pixels });
		}
	}
	for (let offset = 0; offset < pixels.length; offset += 4) {
		if (offset % (frame.width * 4) === 0) throwIfGradingAborted(signal);
		if (palette) {
			pixels[offset] = palette[frame.pixels[offset]!]!;
			pixels[offset + 1] = palette[frame.pixels[offset + 1]!]!;
			pixels[offset + 2] = palette[frame.pixels[offset + 2]!]!;
			pixels[offset + 3] = frame.pixels[offset + 3]! / 255;
			continue;
		}
		const value = applyPreparedManagedSdrGradeStackLinearChannelsV1(prepared,
			frame.pixels[offset]! / scale, frame.pixels[offset + 1]! / scale,
			frame.pixels[offset + 2]! / scale, frame.pixels[offset + 3]! / scale);
		pixels.set(value, offset);
	}
	return Object.freeze({ width: frame.width, height: frame.height, pixels });
}

/** A linear identity and two transfer/range pairs each own at most one table. */
function ungradedBytePalette(prepared: PreparedManagedSdrGradeStackV1): Float32Array {
	const key = ungradedBytePaletteKey(prepared);
	const cached = key === null ? undefined : ungradedBytePalettes.get(key);
	if (cached) return cached;
	const palette = Float32Array.from({ length: 256 }, (_, byte) => applyPreparedManagedSdrGradeStackLinearChannelsV1(
		prepared, byte / 255, byte / 255, byte / 255, 1)[0]);
	if (key !== null) ungradedBytePalettes.set(key, palette);
	return palette;
}

function ungradedBytePaletteKey(prepared: PreparedManagedSdrGradeStackV1): number | null {
	if (Object.getPrototypeOf(prepared) !== Object.prototype || !Object.isFrozen(prepared)) return null;
	for (const key of ['decoding', 'transfer', 'limitedRange', 'grades']) {
		const descriptor = Object.getOwnPropertyDescriptor(prepared, key);
		if (!descriptor || !('value' in descriptor)) return null;
	}
	const { decoding, transfer, limitedRange, grades } = prepared;
	if (!Array.isArray(grades) || Object.getPrototypeOf(grades) !== Array.prototype || !Object.isFrozen(grades)
		|| grades[Symbol.iterator] !== nativeArrayIterator) return null;
	if (decoding === 'linear') return 0;
	if ((decoding !== 'file' && decoding !== 'canvas-readback') || typeof limitedRange !== 'boolean') return null;
	if (transfer === 'srgb') return 1 + Number(limitedRange);
	if (transfer === 'bt709') return 3 + Number(limitedRange);
	return null;
}

function throwIfGradingAborted(signal?: AbortSignal): void {
	if (signal?.aborted) throw signal.reason ?? new DOMException('Exact linear grading was aborted.', 'AbortError');
}

/** Retain the explicit byte boundary used by native/effect adapters. */
export function quantizeUnifiedExactLinearSourceFrame(frame: UnifiedExactLinearSourceFrame) {
	return Object.freeze({ width: frame.width, height: frame.height,
		pixels: Uint8Array.from(frame.pixels, value => Math.round(value * 255)) });
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import { scaleSampleFrame } from '../timeline-time.ts';
import { REX_LOOP_EXTENSION } from './rex-loop-metadata.ts';

/** Slice positions are source frames and follow the same clock rewrite as clip trims. */
export function remappedRexLoopExtensions(
	source: Readonly<{ frameCount: number }> & Readonly<Record<string, unknown>>,
	inputClock: number, outputClock: number, outputFrames: number,
): Readonly<{ opaqueExtensions?: Readonly<Record<string, unknown>> }> {
	if (inputClock === outputClock) return {};
	const extensions = record(source.opaqueExtensions);
	const loop = record(extensions?.[REX_LOOP_EXTENSION]);
	if (!Array.isArray(loop?.sliceFrames)) return {};
	const frames = loop.sliceFrames.filter((frame: unknown): frame is number =>
		typeof frame === 'number' && Number.isSafeInteger(frame) && frame >= 0 && frame < source.frameCount);
	const sliceFrames = [...new Set(frames.map(frame =>
		Math.min(outputFrames - 1, scaleSampleFrame(frame, inputClock, outputClock))))].sort((a, b) => a - b);
	return { opaqueExtensions: { ...extensions, [REX_LOOP_EXTENSION]: { ...loop, sliceFrames } } };
}

function record(value: unknown): Readonly<Record<string, unknown>> | null {
	return value && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : null;
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import { invalidRex, isRexFrameCountAdmitted, type RexGeometry } from './rex-container.ts';

import type { RexLoopMetadata } from './rex-loop-metadata.ts';

const PPQ_PER_QUARTER_NOTE = 15_360;

export interface RexSlice {
	readonly sourceStart: number;
	readonly length: number;
	readonly ppq: number;
	readonly synthetic: boolean;
}

export interface RexRenderSpan {
	readonly start: number;
	readonly sourceStart: number;
	readonly length: number;
}

export interface RexLoopPlan {
	readonly loop: RexLoopMetadata;
	readonly frameCount: number;
	readonly spans: readonly RexRenderSpan[];
}

export function planRexLoop(
	geometry: RexGeometry, start: number, end: number,
	millibpm: number, ppqLength: number, slices: readonly RexSlice[],
): RexLoopPlan {
	if (start < 0 || start >= end || end > geometry.frameCount || millibpm < 20_000 || millibpm > 450_000 || ppqLength < 1) {
		throw invalidRex('returned invalid loop timing');
	}
	const previewTempoBpm = millibpm / 1_000;
	const framesPerTick = geometry.sampleRate * 60 / (previewTempoBpm * PPQ_PER_QUARTER_NOTE);
	const packed = geometry.format === 'rex';
	const frameCount = packed ? Math.round(ppqLength * framesPerTick) : end - start;
	if (!isRexFrameCountAdmitted(frameCount, geometry.channelCount)) throw invalidRex('exceeds the decoded loop size limit');
	const selected = slices.filter(slice => !slice.synthetic && slice.sourceStart >= start && slice.sourceStart < end);
	const sliceFrames = [...new Set(selected.map(slice => packed ? Math.round(slice.ppq * framesPerTick) : slice.sourceStart - start))]
		.filter(frame => frame >= 0 && frame < frameCount).sort((a, b) => a - b);
	const quarterNotes = ppqLength / PPQ_PER_QUARTER_NOTE * 4 / (geometry.beatDenominator ?? 4);
	const tempoBpm = geometry.format === 'rex2'
		? Math.round(quarterNotes * 60_000 * geometry.sampleRate / frameCount) / 1_000 : previewTempoBpm;
	const spans = packed ? placedSlices(selected, framesPerTick, frameCount, geometry.frameCount)
		: [{ sourceStart: start, start: 0, length: frameCount }];
	return { frameCount, spans, loop: { format: geometry.format, tempoBpm, previewTempoBpm, sliceFrames } };
}

function placedSlices(slices: readonly RexSlice[], framesPerTick: number, frames: number, sourceFrames: number): RexRenderSpan[] {
	const mapped = slices.map(slice => ({ start: Math.round(slice.ppq * framesPerTick), sourceStart: slice.sourceStart, length: slice.length }))
		.filter(slice => slice.start >= 0 && slice.start < frames && slice.length > 0)
		.sort((a, b) => a.start - b.start);
	if (!mapped.length) throw invalidRex('has no playable legacy slices');
	return mapped.flatMap((span, index) => {
		const next = mapped[index + 1]?.start ?? frames;
		const length = Math.min(span.length, next - span.start, sourceFrames - span.sourceStart);
		return length > 0 ? [{ ...span, length }] : [];
	});
}

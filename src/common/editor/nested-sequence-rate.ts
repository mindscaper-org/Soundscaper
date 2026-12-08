/* SPDX-License-Identifier: AGPL-3.0-only */

import type { SequenceRationalRate } from './sequence-timecode.ts';

interface NestedSequenceRateRange {
	readonly sequenceId: string;
	readonly sourceSequenceId: string;
	readonly sequenceStartFrame: number;
	readonly sequenceFrameCount: number;
	readonly sourceInFrame: number;
	readonly sourceFrameCount: number;
}

export function conformNestedSequenceFrame(frame: number, previous: SequenceRationalRate, next: SequenceRationalRate): number {
	const numerator = BigInt(frame) * BigInt(previous.den) * BigInt(next.num);
	const denominator = BigInt(previous.num) * BigInt(next.den);
	if (numerator % denominator !== 0n) {
		throw new RangeError('Changing the sequence rate would move a nested placement off its exact frame grid.');
	}
	const conformed = numerator / denominator;
	if (conformed > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('The nested placement frame exceeds the safe-integer range.');
	return Number(conformed);
}

/** Use the command's exact frame-grid arithmetic to preflight the affected endpoints. */
export function admitsNestedSequenceRate(
	placements: readonly NestedSequenceRateRange[],
	sequenceId: string,
	previous: SequenceRationalRate,
	next: SequenceRationalRate,
): boolean {
	try {
		for (const placement of placements) {
			if (placement.sequenceId === sequenceId) {
				conformNestedSequenceFrame(placement.sequenceStartFrame, previous, next);
				conformNestedSequenceFrame(placement.sequenceStartFrame + placement.sequenceFrameCount, previous, next);
			}
			if (placement.sourceSequenceId === sequenceId) {
				conformNestedSequenceFrame(placement.sourceInFrame, previous, next);
				conformNestedSequenceFrame(placement.sourceInFrame + placement.sourceFrameCount, previous, next);
			}
		}
		return true;
	} catch {
		return false;
	}
}

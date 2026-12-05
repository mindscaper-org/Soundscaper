/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
	acknowledgeNativeMediaTransferBytes,
	admitNativeMediaTransferChunk,
	createNativeMediaTransferStream,
	nativeMediaTransferCredit,
	nativeMediaTransferIsComplete,
	NativeMediaTransferError,
} from '../src/common/editor/native-media-transfer-sequence.ts';
import {
	evaluateNativeMediaSemanticComparison,
	NativeMediaComparisonError,
	type NativeMediaComparisonMeasurementV1,
} from '../src/common/editor/native-media-semantic-comparison.ts';
import { createBoundedAudioChunk, createBoundedByteChunk } from '../src/common/editor/platform/bounded-transfer.ts';

function finalPacket(sequence: number) {
	return createBoundedByteChunk(new Uint8Array([5, 6]), { sequence, maximumByteLength: 2, final: true });
}

test('native transfer credit reopens as audio is acknowledged and closes only after the final packet drains', () => {
	const initial = createNativeMediaTransferStream(5);
	const audio = createBoundedAudioChunk([new Float32Array([0.25])], { sequence: 0, maximumFrameCount: 1 });
	const queued = admitNativeMediaTransferChunk(initial, audio);
	assert.equal(nativeMediaTransferCredit(initial), 5);
	assert.equal(nativeMediaTransferCredit(queued), 1);
	assert.equal(nativeMediaTransferIsComplete(queued), false);
	assert.throws(() => admitNativeMediaTransferChunk(queued, finalPacket(1)), {
		name: 'NativeMediaTransferError', violation: 'window-exceeded',
	});

	const reopened = acknowledgeNativeMediaTransferBytes(queued, 3);
	assert.equal(nativeMediaTransferCredit(reopened), 4);
	const finished = admitNativeMediaTransferChunk(reopened, finalPacket(1));
	assert.deepEqual(finished, {
		windowBytes: 5, nextSequence: 2, admittedBytes: 6, acknowledgedBytes: 3, inFlightBytes: 3, finished: true,
	});
	assert.equal(nativeMediaTransferIsComplete(finished), false);
	assert.equal(nativeMediaTransferIsComplete(acknowledgeNativeMediaTransferBytes(finished, 3)), true);
});

test('native transfer rejects replay, gaps, cancellation and bytes beyond the final packet', () => {
	assert.throws(() => createNativeMediaTransferStream(0), RangeError);
	const initial = createNativeMediaTransferStream();
	const closed = admitNativeMediaTransferChunk(initial, finalPacket(0));
	const first = createBoundedByteChunk(new Uint8Array([1]), { sequence: 0, maximumByteLength: 1 });
	const open = admitNativeMediaTransferChunk(initial, first);
	for (const [action, violation] of [
		[() => admitNativeMediaTransferChunk(open, first), 'replayed'],
		[() => admitNativeMediaTransferChunk(initial, finalPacket(1)), 'out-of-order'],
		[() => admitNativeMediaTransferChunk(closed, finalPacket(1)), 'after-final'],
		[() => admitNativeMediaTransferChunk(initial, first, AbortSignal.abort()), 'aborted'],
		[() => acknowledgeNativeMediaTransferBytes(open, 2), 'over-acknowledged'],
	] as const) {
		assert.throws(action, error => error instanceof NativeMediaTransferError && error.violation === violation);
	}
	assert.throws(() => acknowledgeNativeMediaTransferBytes(open, -1), RangeError);
	assert.equal(nativeMediaTransferCredit(initial), nativeMediaTransferCredit(createNativeMediaTransferStream()));
});

const planFingerprint = 'a'.repeat(64);
const measurement: NativeMediaComparisonMeasurementV1 = {
	mode: 'lossless', referencePlanFingerprint: planFingerprint, candidatePlanFingerprint: planFingerprint,
	referenceFrameCount: 12, candidateFrameCount: 12, mismatchedFrameCount: 0, endpointFrameDelta: -1,
};

test('native media parity reports each real divergence and accepts one frame of signed endpoint error', () => {
	assert.deepEqual(evaluateNativeMediaSemanticComparison(measurement), {
		agreed: true, mode: 'lossless', failures: [],
	});
	assert.deepEqual(evaluateNativeMediaSemanticComparison({
		...measurement, candidatePlanFingerprint: 'b'.repeat(64), candidateFrameCount: 11,
		mismatchedFrameCount: 1, endpointFrameDelta: -2,
	}).failures, ['plan-fingerprint-diverged', 'frame-count-diverged', 'pixel-mismatch-in-lossless-path', 'endpoint-drift-exceeded']);
	assert.deepEqual(evaluateNativeMediaSemanticComparison({
		...measurement, mode: 'lossy', ssim: 0.994, psnrDb: 44,
	}).failures, ['ssim-below-threshold', 'psnr-below-threshold']);
	assert.equal(evaluateNativeMediaSemanticComparison({
		...measurement, mode: 'lossy', ssim: 0.995, psnrDb: Infinity, endpointFrameDelta: 1,
	}).agreed, true);
});

test('native media parity refuses missing or malformed evidence before applying thresholds', () => {
	const invalid: Partial<NativeMediaComparisonMeasurementV1>[] = [
		{ mode: undefined }, { candidatePlanFingerprint: 'b' }, { referenceFrameCount: -1 },
		{ mismatchedFrameCount: undefined }, { endpointFrameDelta: 0.5 },
		{ mode: 'lossy', ssim: NaN, psnrDb: 50 }, { mode: 'lossy', ssim: 1, psnrDb: NaN },
	];
	for (const patch of invalid) {
		// Exercise validation at the measurement boundary, where decoded input can be incomplete.
		assert.throws(() => evaluateNativeMediaSemanticComparison({ ...measurement, ...patch }), NativeMediaComparisonError);
	}
});

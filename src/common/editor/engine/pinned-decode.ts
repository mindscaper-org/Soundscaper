/* SPDX-License-Identifier: AGPL-3.0-only */

import { raceAbortableRead } from '../../foundation/abort-race.ts';

// `decodeAudioData` resamples its output to the decoding context's rate, and the
// Web Audio API offers no way to ask it not to. Decoding on a throwaway offline
// context pinned to the file's own rate leaves it nothing to resample, so an
// imported 44.1 kHz MP3 keeps the rate it was authored at instead of inheriting
// whatever the output device happens to run at. A browser without an
// OfflineAudioContext, or one that refuses the rate, falls back to the realtime
// context and decodes as it always did.

const MINIMUM_DECODE_SAMPLE_RATE = 3_000;
const MAXIMUM_DECODE_SAMPLE_RATE = 768_000;
const MAXIMUM_RETRY_BYTES = 1024 * 1024;
const SMALL_DECODE_TIMEOUT_MS = 10_000;
const STALLED = Symbol('stalled native audio decode');

interface PinnedDecodeContext {
	readonly sampleRate: number;
	decodeAudioData?(encoded: ArrayBuffer): Promise<AudioBuffer>;
}

type NativeDecoder = (encoded: ArrayBuffer) => Promise<AudioBuffer>;
type OfflineDecoder = (sampleRate: number) => PinnedDecodeContext;

/** Rates outside what a browser will render return null and decode unpinned. */
export function normalizeDecodeSampleRate(sampleRate: unknown): number | null {
	const rate = Number(sampleRate);
	if (!Number.isFinite(rate)) return null;
	return rate >= MINIMUM_DECODE_SAMPLE_RATE && rate <= MAXIMUM_DECODE_SAMPLE_RATE ? rate : null;
}

/** Resolves to null whenever the pinned decode cannot stand in for the realtime one. */
export async function decodeAtSourceSampleRate(
	createContext: OfflineDecoder,
	encoded: ArrayBuffer,
	sampleRate: number,
	signal?: AbortSignal,
): Promise<AudioBuffer | null> {
	const first = await attemptPinnedDecode(createContext, encoded, sampleRate, signal);
	if (first !== STALLED) return first;
	// Each native context owns a decoder. Keep the original clock when a stalled
	// small decode needs a fresh context. Larger files retain one native attempt.
	const second = await attemptPinnedDecode(createContext, encoded, sampleRate, signal);
	if (!second || second === STALLED) throw timeoutError();
	return second;
}

/** A realtime context already at the source rate only needs an offline context after a stall. */
export async function decodeAtMatchingSampleRate(
	decode: NativeDecoder,
	createOffline: OfflineDecoder,
	encoded: ArrayBuffer,
	sampleRate: number,
	signal?: AbortSignal,
): Promise<AudioBuffer> {
	if (encoded.byteLength > MAXIMUM_RETRY_BYTES) return raceAbortableRead(() => decode(encoded), signal);
	const first = await decodeWithDeadline(decode, encoded, signal);
	if (first !== STALLED) return first;
	const second = await attemptPinnedDecode(createOffline, encoded, sampleRate, signal);
	if (!second || second === STALLED) throw timeoutError();
	return second;
}

async function attemptPinnedDecode(
	createContext: OfflineDecoder, encoded: ArrayBuffer, sampleRate: number, signal?: AbortSignal,
): Promise<AudioBuffer | null | typeof STALLED> {
	signal?.throwIfAborted();
	try {
		const context = createContext(sampleRate);
		const native = context?.decodeAudioData;
		if (typeof native !== 'function' || context.sampleRate !== sampleRate) return null;
		const decoded = await decodeWithDeadline(native.bind(context), encoded, signal);
		return decoded === STALLED || decoded?.length ? decoded : null;
	} catch {
		signal?.throwIfAborted();
		return null;
	}
}

async function decodeWithDeadline(decode: NativeDecoder, encoded: ArrayBuffer, signal?: AbortSignal): Promise<AudioBuffer | typeof STALLED> {
	// A native attempt can detach its input. Keep the bytes for retry or fallback.
	const read = () => decode(encoded.slice(0));
	if (encoded.byteLength > MAXIMUM_RETRY_BYTES) return raceAbortableRead(read, signal);
	const timeout = new AbortController();
	const timer = setTimeout(() => timeout.abort(STALLED), SMALL_DECODE_TIMEOUT_MS);
	try {
		return await raceAbortableRead(read, signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal);
	} catch (error) {
		if (error === STALLED) return STALLED;
		throw error;
	} finally { clearTimeout(timer); }
}

function timeoutError(): DOMException {
	return new DOMException('Native audio decoding timed out.', 'TimeoutError');
}

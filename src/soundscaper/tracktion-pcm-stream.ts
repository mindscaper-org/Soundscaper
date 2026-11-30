/* SPDX-License-Identifier: AGPL-3.0-only */

import type { ProductAudioMixStream } from '../common/editor/controller/export/export-snapshot-renderer.ts';

export const tracktionPcmPacketFrames = 8192;
export const tracktionPcmStreamClosed = -1;

interface TracktionPcmGeometry {
	readonly sampleRate: number;
	readonly channelCount: number;
	readonly frameCount: number;
}

export interface TracktionPcmEndpoint extends TracktionPcmGeometry {
	readonly shared: SharedArrayBuffer;
	readonly ready: MessagePort;
}

export function tracktionPcmStreamViews(shared: SharedArrayBuffer, channelCount: number) {
	const bytes = Int32Array.BYTES_PER_ELEMENT + channelCount * tracktionPcmPacketFrames * Float32Array.BYTES_PER_ELEMENT;
	if (!Number.isInteger(channelCount) || channelCount < 2 || channelCount > 32 || shared.byteLength !== bytes) {
		throw new RangeError('The Tracktion PCM stream has invalid channel storage.');
	}
	return { status: new Int32Array(shared, 0, 1), samples: new Float32Array(shared, Int32Array.BYTES_PER_ELEMENT) };
}

/** The renderer owns the slot until publication. The reader releases it after copying a packet. */
export function openTracktionPcmStream({ sampleRate, channelCount, frameCount, discard }: TracktionPcmGeometry & { readonly discard: number },
	signal: AbortSignal, render: (endpoint: TracktionPcmEndpoint, signal: AbortSignal) => Promise<void>): ProductAudioMixStream {
	signal.throwIfAborted();
	if (!Number.isSafeInteger(sampleRate) || sampleRate <= 0 || !Number.isInteger(channelCount) || channelCount < 1 || channelCount > 32) {
		throw new RangeError('The Tracktion PCM stream has invalid audio geometry.');
	}
	if (!Number.isSafeInteger(frameCount) || !Number.isSafeInteger(discard) || discard < 0 || discard >= frameCount) {
		throw new RangeError('The Tracktion PCM stream has an invalid range.');
	}
	const nativeChannels = Math.max(2, channelCount);
	const sampleBytes = nativeChannels * tracktionPcmPacketFrames * Float32Array.BYTES_PER_ELEMENT;
	const shared = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT + sampleBytes);
	const { status, samples } = tracktionPcmStreamViews(shared, nativeChannels);
	const ready = new MessageChannel();
	const retired = new AbortController();
	const renderSignal = AbortSignal.any([signal, retired.signal]);
	let notify: (() => void) | undefined;
	let completion: Promise<void> | undefined;
	let settled = false;
	let failure: { reason: unknown } | undefined;
	const wake = () => { notify?.(); notify = undefined; };
	const cancel = () => {
		Atomics.store(status, 0, tracktionPcmStreamClosed);
		Atomics.notify(status, 0);
		wake();
	};
	ready.port1.onmessage = wake;
	renderSignal.addEventListener('abort', cancel, { once: true });
	return { sampleRate, frameCount: frameCount - discard, chunks: { [Symbol.asyncIterator]: read }, dispose };

	async function dispose(): Promise<void> {
		retired.abort();
		ready.port1.close();
		ready.port2.close();
		await completion;
	}

	async function* read(): AsyncGenerator<readonly Float32Array[]> {
		if (completion) throw new Error('The Tracktion PCM stream has already been used.');
		renderSignal.throwIfAborted();
		const endpoint = { sampleRate, channelCount: nativeChannels, frameCount, shared, ready: ready.port2 };
		completion = Promise.resolve().then(() => render(endpoint, renderSignal)).then(() => {
			settled = true;
			wake();
		}, (reason: unknown) => {
			failure = { reason };
			settled = true;
			wake();
		});
		try {
			for (let frame = 0; frame < frameCount;) {
				renderSignal.throwIfAborted();
				if (failure) throw failure.reason;
				const count = Atomics.load(status, 0);
				if (count === 0 && !settled) {
					await new Promise<void>(resolve => { notify = resolve; });
					continue;
				}
				if (count !== Math.min(tracktionPcmPacketFrames, frameCount - frame)) {
					throw new Error('The Tracktion PCM stream returned an incomplete packet.');
				}
				const trim = Math.min(count, Math.max(0, discard - frame));
				const channels = trim < count ? Array.from({ length: channelCount }, (_, channel) => {
					const start = channel * tracktionPcmPacketFrames;
					return samples.slice(start + trim, start + count);
				}) : null;
				frame += count;
				Atomics.store(status, 0, 0);
				Atomics.notify(status, 0, 1);
				if (channels) yield channels;
			}
			await completion;
			renderSignal.throwIfAborted();
			if (failure) throw failure.reason;
		} finally { await dispose(); }
	}
}

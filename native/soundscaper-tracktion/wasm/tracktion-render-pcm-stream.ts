/* SPDX-License-Identifier: AGPL-3.0-only */

import { tracktionPcmPacketFrames, tracktionPcmStreamViews, type TracktionPcmEndpoint } from '../../../src/soundscaper/tracktion-pcm-stream.ts';

const packetTimeoutMs = 60_000;
const sampleBytes = Float32Array.BYTES_PER_ELEMENT;

interface ActivePcmStream extends ReturnType<typeof tracktionPcmStreamViews> {
	id: number;
	endpoint: TracktionPcmEndpoint;
	begun: boolean;
	written: number;
	failure?: string;
}

export function createTracktionRenderPcmStream() {
	let active: ActivePcmStream | undefined;
	return { run, begin, publish };

	async function run<Result extends { readonly error?: string }>(id: number, endpoint: TracktionPcmEndpoint, render: () => Promise<Result>): Promise<Result> {
		if (active) throw new Error('A Tracktion PCM stream is already open.');
		const stream: ActivePcmStream = { id, endpoint, begun: false, written: 0, ...tracktionPcmStreamViews(endpoint.shared, endpoint.channelCount) };
		active = stream;
		try {
			const result = await render();
			if (stream.failure) throw new Error(stream.failure);
			if (!result.error && (!stream.begun || stream.written !== endpoint.frameCount)) {
				throw new Error('Tracktion did not produce the complete PCM stream.');
			}
			return result;
		} finally {
			active = undefined;
			endpoint.ready.close();
		}
	}

	function begin(id: number, channels: number, sampleRate: number, frameCount: number): number {
		const stream = active;
		if (stream?.id !== id || stream.begun || Atomics.load(stream.status, 0) !== 0) return 0;
		const expected = stream.endpoint;
		if (channels !== expected.channelCount || sampleRate !== expected.sampleRate || frameCount !== expected.frameCount) return 0;
		stream.begun = true;
		return tracktionPcmPacketFrames;
	}

	function publish(heap: Uint8Array, id: number, pointers: number, frames: number): boolean {
		const stream = active;
		if (stream?.id !== id || !stream.begun) return false;
		const { endpoint, status, samples, written } = stream;
		if (frames <= 0 || frames !== Math.min(tracktionPcmPacketFrames, endpoint.frameCount - written)) {
			return rejectPacket(stream, 'Tracktion returned an unexpected PCM packet length.');
		}
		if (pointers <= 0 || pointers % sampleBytes || pointers > heap.byteLength - endpoint.channelCount * sampleBytes) {
			return rejectPacket(stream, 'Tracktion PCM channel pointers were outside the current WASM heap.');
		}
		const occupied = Atomics.load(status, 0);
		if (occupied > 0) Atomics.wait(status, 0, occupied, packetTimeoutMs);
		const available = Atomics.load(status, 0);
		if (available < 0) return false;
		if (available > 0) return rejectPacket(stream, 'The export encoder did not release its Tracktion PCM packet.');
		const addresses = new Uint32Array(heap.buffer, pointers, endpoint.channelCount);
		for (const [channel, address] of addresses.entries()) {
			if (address === 0 || address % sampleBytes || address > heap.byteLength - frames * sampleBytes) {
				return rejectPacket(stream, 'Tracktion PCM samples were outside the current WASM heap.');
			}
			samples.set(new Float32Array(heap.buffer, address, frames), channel * tracktionPcmPacketFrames);
		}
		if (Atomics.compareExchange(status, 0, 0, frames) !== 0) return false;
		stream.written += frames;
		endpoint.ready.postMessage(null);
		return true;
	}
}

function rejectPacket(stream: ActivePcmStream, reason: string): false {
	stream.failure = reason;
	return false;
}

/* SPDX-License-Identifier: AGPL-3.0-only */

export const TRACKTION_BLOCK_FRAMES = 128;
export type TracktionAudioBuffers = Readonly<{
	output: SharedArrayBuffer;
	capture?: SharedArrayBuffer;
	startFrame?: SharedArrayBuffer;
	pipelineFrames?: 768 | 1536;
}>;

const minimumCapacity = 2048;
const maximumCapacity = 32_768;
const standardSampleRate = 48_000;
const cursorBytes = 2 * Int32Array.BYTES_PER_ELEMENT;
const frameBytes = 2 * Float32Array.BYTES_PER_ELEMENT;

const allocateQueue = (capacity: number): SharedArrayBuffer => new SharedArrayBuffer(cursorBytes + capacity * frameBytes);

export function createTracktionOutputBuffer(sampleRate: number, outputLatency: number): SharedArrayBuffer {
	if (!Number.isFinite(sampleRate) || sampleRate <= standardSampleRate) return allocateQueue(minimumCapacity);
	// A browser resampling high-rate output can render a burst longer than one worklet quantum.
	const normalBufferSeconds = minimumCapacity / standardSampleRate;
	const bufferingSeconds = Number.isFinite(outputLatency) ? Math.max(normalBufferSeconds, outputLatency) : normalBufferSeconds;
	const demand = Math.min(maximumCapacity, Math.ceil(sampleRate * bufferingSeconds));
	return allocateQueue(2 ** Math.ceil(Math.log2(demand)));
}

/** One audio producer and one consumer share interleaved stereo samples. */
export class TracktionAudioQueue {
	readonly shared: SharedArrayBuffer;
	readonly #capacity: number;
	readonly #cursor: Int32Array;
	readonly #samples: Float32Array;
	// Each side owns its cursor until that producer or consumer retires.
	#written: number | undefined;
	#consumed: number | undefined;

	constructor(shared = allocateQueue(minimumCapacity)) {
		const capacity = (shared.byteLength - cursorBytes) / frameBytes;
		if (!Number.isInteger(capacity) || capacity < minimumCapacity || capacity > maximumCapacity || (capacity & (capacity - 1)) !== 0) {
			throw new RangeError('Invalid Tracktion audio queue size');
		}
		this.shared = shared;
		this.#capacity = capacity;
		this.#cursor = new Int32Array(shared, 0, 2);
		this.#samples = new Float32Array(shared, cursorBytes);
	}

	writableBlocks(targetFrames = this.#capacity): number {
		const written = this.#written ??= Atomics.load(this.#cursor, 0);
		const consumed = Atomics.load(this.#cursor, 1);
		return Math.max(0, Math.floor((Math.min(this.#capacity, targetFrames) - ((written - consumed) >>> 0)) / TRACKTION_BLOCK_FRAMES));
	}

	get drained(): boolean {
		const written = this.#written ??= Atomics.load(this.#cursor, 0);
		return written === Atomics.load(this.#cursor, 1);
	}

	writeBlock(planar: Float32Array, frames = TRACKTION_BLOCK_FRAMES): void {
		const written = this.#written ??= Atomics.load(this.#cursor, 0);
		const mask = this.#capacity - 1;
		for (let index = 0; index < frames; index += 1) {
			const frame = ((written + index) & mask) * 2;
			this.#samples[frame] = planar[index];
			this.#samples[frame + 1] = planar[index + TRACKTION_BLOCK_FRAMES];
		}
		this.#written = (written + frames) | 0;
		Atomics.store(this.#cursor, 0, this.#written);
	}

	read(left: Float32Array, right: Float32Array, offset = 0): void {
		const consumed = this.#consumed ??= Atomics.load(this.#cursor, 1);
		const written = Atomics.load(this.#cursor, 0);
		const count = Math.min(Math.min(left.length, right.length) - offset, (written - consumed) >>> 0);
		const mask = this.#capacity - 1;
		left.fill(0, 0, offset);
		right.fill(0, 0, offset);
		for (let index = 0; index < count; index += 1) {
			const frame = ((consumed + index) & mask) * 2;
			left[offset + index] = this.#samples[frame];
			right[offset + index] = this.#samples[frame + 1];
		}
		left.fill(0, offset + count);
		right.fill(0, offset + count);
		this.#consumed = (consumed + count) | 0;
		Atomics.store(this.#cursor, 1, this.#consumed);
	}
}

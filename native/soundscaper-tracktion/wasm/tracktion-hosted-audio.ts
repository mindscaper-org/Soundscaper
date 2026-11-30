/* SPDX-License-Identifier: AGPL-3.0-only */

import { TRACKTION_BLOCK_FRAMES, TracktionAudioQueue, type TracktionAudioBuffers } from '../../../src/soundscaper/tracktion-audio-queue.ts';
import { TracktionCaptureQueue } from '../../../src/soundscaper/tracktion-capture-queue.ts';

export interface HostedAudioRuntime {
	HEAPU8: Uint8Array;
	_malloc(size: number): number;
	_free(pointer: number): void;
	_soundscaper_read_playback(output: number, input: number, frames: number): number;
}

const burstBlocks = 16;
const outputSamples = TRACKTION_BLOCK_FRAMES * 2;
const waitForWorker = () => new Promise<void>((resolve) => setTimeout(resolve, 4));

export class TracktionHostedAudio {
	readonly #runtime: HostedAudioRuntime;
	readonly #output: TracktionAudioQueue;
	readonly #pipelineFrames: TracktionAudioBuffers['pipelineFrames'];
	readonly #capture: TracktionCaptureQueue | undefined;
	readonly #pointer: number;
	readonly #inputPointer: number;
	#outputView: Float32Array | undefined;
	#inputView: Float32Array | undefined;
	#timer: ReturnType<typeof setInterval> | undefined;
	#onDrained: (() => void) | undefined;
	#ending = false;

	constructor(runtime: HostedAudioRuntime, buffers: TracktionAudioBuffers) {
		this.#runtime = runtime;
		this.#output = new TracktionAudioQueue(buffers.output);
		this.#pipelineFrames = buffers.pipelineFrames;
		this.#capture = buffers.capture && new TracktionCaptureQueue(buffers.capture);
		this.#pointer = runtime._malloc((outputSamples + (this.#capture ? TRACKTION_BLOCK_FRAMES : 0)) * Float32Array.BYTES_PER_ELEMENT);
		if (!this.#pointer) throw new Error('Tracktion ran out of audio memory');
		this.#inputPointer = this.#capture ? this.#pointer + outputSamples * Float32Array.BYTES_PER_ELEMENT : 0;
	}

	start(onDrained?: () => void): void {
		this.#onDrained = onDrained;
		this.#ending = false;
		this.resume();
	}

	resume(): void {
		if (this.#timer !== undefined) return;
		this.#timer = setInterval(() => this.#produce(), 4);
		this.#produce();
	}

	pause(): void {
		clearInterval(this.#timer);
		this.#timer = undefined;
	}

	async drain(): Promise<void> {
		const capture = this.#capture;
		if (!capture) return;
		this.pause();
		capture.seal();
		while (!capture.sealed || capture.readableFrames()) {
			this.#produce();
			if (!capture.sealed || capture.readableFrames()) await waitForWorker();
		}
	}

	stop(): void {
		this.pause();
		this.#runtime._free(this.#pointer);
	}

	#produce(): void {
		if (this.#ending) {
			if (this.#output.drained) {
				this.pause();
				this.#onDrained?.();
			}
			return;
		}
		const capture = this.#capture;
		const { buffer } = this.#runtime.HEAPU8;
		if (this.#outputView?.buffer !== buffer) {
			this.#outputView = new Float32Array(buffer, this.#pointer, outputSamples);
			this.#inputView = capture && new Float32Array(buffer, this.#inputPointer, TRACKTION_BLOCK_FRAMES);
		}
		const output = this.#outputView;
		const input = this.#inputView;
		// The worklet can only free more output space during a playback tick.
		const blocks = capture ? burstBlocks : this.#output.writableBlocks(this.#pipelineFrames);
		for (let block = 0; block < blocks; block += 1) {
			const frames = capture && input ? capture.peek(input) : TRACKTION_BLOCK_FRAMES;
			if (frames === 0) return;
			const result = this.#runtime._soundscaper_read_playback(this.#pointer, this.#inputPointer, frames);
			if (result === 0) return;
			if (result < 0) {
				// A terminal callback encodes the remaining project frames as -(frames + 1).
				const remaining = -result - 1;
				if (remaining) this.#output.writeBlock(output, remaining);
				this.#ending = true;
				return;
			}
			capture?.consume(frames);
			if (frames === TRACKTION_BLOCK_FRAMES && (!capture || this.#output.writableBlocks())) this.#output.writeBlock(output);
		}
	}
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import type { EngineAudioContext } from '../common/editor/engine/public-api.ts';
import { raceAbortablePromise, raceAbortableRead } from '../common/foundation/abort-race.ts';
import { createTracktionOutputBuffer, TRACKTION_BLOCK_FRAMES, type TracktionAudioBuffers } from './tracktion-audio-queue.ts';
import { TracktionCaptureQueue } from './tracktion-capture-queue.ts';

type Microphone = Readonly<{
	stream: MediaStream;
	source: MediaStreamAudioSourceNode;
	queue: TracktionCaptureQueue;
}>;
type AudioPreparation = Readonly<{ ready: Promise<void>; abort: AbortController; loadingWorklet: boolean }>;

const audioStartupTimeoutMs = 10_000;
const workletPath = '/tracktion/tracktion-audio-worklet.js';
const microphoneDisconnected = 'The browser microphone disconnected while Tracktion was starting';

function stopMicrophoneTracks(stream: MediaStream): void {
	for (const track of stream.getTracks()) track.stop();
}

export class TracktionWebAudio {
	#context: EngineAudioContext | undefined;
	#borrowedContext = false;
	readonly #preparedWorklets = new WeakSet<AudioContext>();
	#preparing: AudioPreparation | undefined;
	#node: AudioWorkletNode | undefined;
	#microphone: Microphone | undefined;
	#retryWorklet = false;
	#outputLatency = 0;
	#outputDeviceId = '';

	get playing(): boolean { return this.#node !== undefined; }

	async setOutputDevice(deviceId: string): Promise<void> {
		const context = this.#context;
		if (context && (deviceId || this.#outputDeviceId) && context.sinkId !== deviceId) {
			if (!context.setSinkId && deviceId) throw new DOMException('Audio output selection is not supported by this browser.', 'NotSupportedError');
			await context.setSinkId?.(deviceId);
		}
		this.#outputDeviceId = deviceId;
	}

	async prepare(sampleRate: number, captureContext?: EngineAudioContext): Promise<void> {
		const borrowed = captureContext !== undefined;
		if (this.#context && (this.#borrowedContext !== borrowed || (borrowed && this.#context !== captureContext))) await this.close();
		if (this.#preparing) {
			await this.#preparing.ready;
			return;
		}
		const context = captureContext ?? this.#context ?? new AudioContext({ sampleRate });
		const loadingWorklet = !this.#preparedWorklets.has(context);
		this.#context = context;
		this.#borrowedContext = borrowed;
		const abort = new AbortController();
		const deadline = setTimeout(() => abort.abort(new Error('Browser audio startup timed out. Try again.')), audioStartupTimeoutMs);
		const ready = raceAbortableRead(async () => {
			if (context.sampleRate !== sampleRate) throw new Error('The browser could not use the Tracktion project sample rate');
			if (!loadingWorklet) {
				await context.resume();
				return;
			}
			// A failed request can remain in the browser cache after its context closes.
			const module = this.#retryWorklet ? `${workletPath}?retry=${crypto.randomUUID()}` : workletPath;
			await Promise.all([context.resume(), context.audioWorklet.addModule(module),
				!borrowed && this.#outputDeviceId && this.setOutputDevice(this.#outputDeviceId)]);
			this.#preparedWorklets.add(context);
		}, abort.signal, 'immediate');
		const preparing = this.#preparing = { ready, abort, loadingWorklet };
		try {
			await ready;
		} catch (error) {
			this.#closeStartingOutput(context);
			throw error;
		} finally {
			clearTimeout(deadline);
			if (this.#preparing === preparing) this.#preparing = undefined;
		}
	}

	outputBuffer(): SharedArrayBuffer {
		const context = this.#context;
		if (!context) throw new Error('Prepare the browser audio output before playing');
		// Resume can temporarily report zero before the browser output clock restarts.
		const latency = context.outputLatency;
		if (Number.isFinite(latency)) this.#outputLatency = Math.max(this.#outputLatency, latency);
		return createTracktionOutputBuffer(context.sampleRate, this.#outputLatency);
	}

	async microphoneBuffers(sampleRate: number): Promise<TracktionAudioBuffers> {
		const devices = navigator.mediaDevices;
		if (!devices?.getUserMedia) throw new Error('Browser microphone recording is unavailable');
		// Start output and ask for the input in the same user gesture.
		const startup = new AbortController();
		const preparing = this.prepare(sampleRate);
		const context = this.#context;
		let microphoneRefused = false;
		void preparing.catch((error: unknown) => {
			if (!microphoneRefused) startup.abort(error);
		});
		const requesting = devices.getUserMedia({
			audio: { channelCount: { ideal: 1 }, echoCancellation: false, autoGainControl: false, noiseSuppression: false },
		}).catch((error: unknown) => {
			microphoneRefused = true;
			this.#closeStartingOutput(context);
			throw error;
		});
		const disconnected = new Error(microphoneDisconnected);
		let stream: MediaStream | undefined;
		try {
			stream = await raceAbortablePromise(requesting, startup.signal);
			const tracks = stream.getAudioTracks();
			const hasLiveTrack = () => tracks.some((track) => track.readyState === 'live');
			if (!hasLiveTrack()) throw disconnected;
			const interrupt = () => startup.abort(disconnected);
			for (const track of tracks) track.addEventListener('ended', interrupt, { signal: startup.signal });
			await raceAbortablePromise(preparing, startup.signal);
			if (!hasLiveTrack()) throw disconnected;
			if (!context || this.#context !== context) throw new Error('Browser audio output is unavailable');
			const source = context.createMediaStreamSource(stream);
			const queue = new TracktionCaptureQueue();
			this.#microphone = { stream, source, queue };
			return { output: this.outputBuffer(), capture: queue.shared };
		} catch (error) {
			if (error === disconnected) this.#closeStartingOutput(context);
			if (stream) stopMicrophoneTracks(stream);
			// The browser permission prompt can still resolve after this startup has ended.
			else void requesting.then(stopMicrophoneTracks).catch(() => undefined);
			throw error;
		} finally {
			startup.abort();
		}
	}

	#closeStartingOutput(context: AudioContext | undefined): void {
		if (this.#context !== context || !this.#preparing) return;
		this.#retryWorklet ||= this.#preparing.loadingWorklet;
		// An interrupted context can keep its resume promise pending after we abort startup.
		void this.close().catch(() => undefined);
	}

	connect(buffers: TracktionAudioBuffers, onInterrupted?: () => void): void {
		const context = this.#context;
		if (!context) throw new Error('Prepare the browser audio output before playing');
		const microphone = buffers.capture ? this.#microphone : undefined;
		if (buffers.capture && !microphone?.stream.getAudioTracks().some((track) => track.readyState === 'live')) {
			throw new Error(microphoneDisconnected);
		}
		const node = new AudioWorkletNode(context, 'soundscaper-tracktion-output', {
			numberOfInputs: microphone ? 1 : 0, numberOfOutputs: 1, outputChannelCount: [2],
			channelCount: 1, channelCountMode: 'explicit', processorOptions: buffers,
		});
		this.#disconnectOutput();
		this.#node = node;
		if (microphone) {
			const interrupt = () => {
				if (this.#microphone !== microphone) return;
				this.sealCapture();
				onInterrupted?.();
			};
			node.port.onmessage = interrupt;
			node.addEventListener('processorerror', interrupt, { once: true });
			for (const track of microphone.stream.getAudioTracks()) track.addEventListener('ended', interrupt, { once: true });
			microphone.source.connect(node);
		}
		node.connect(context.destination);
	}

	sealCapture(): void {
		const microphone = this.#microphone;
		this.#microphone = undefined;
		if (!microphone) return;
		microphone.queue.seal();
		microphone.source.disconnect();
		stopMicrophoneTracks(microphone.stream);
	}

	#disconnectOutput(): void {
		this.#node?.disconnect();
		this.#node?.port.close();
		this.#node = undefined;
	}

	#disconnect(): void {
		this.sealCapture();
		this.#disconnectOutput();
	}

	async stop(): Promise<void> {
		this.#disconnect();
		const context = this.#context;
		if (context && !this.#borrowedContext && context.state !== 'closed' && context.state !== 'suspended') {
			// Preserve the transport reply if the browser rejects output cleanup.
			await context.suspend().catch(() => undefined);
		}
	}

	async finishPlayback(): Promise<boolean> {
		const context = this.#context;
		const node = this.#node;
		if (!context || !node) return false;
		// The worklet consumed the last samples. Let the current quantum and output device finish them.
		const base = Number.isFinite(context.baseLatency) ? Math.max(0, context.baseLatency) : 0;
		const reported = context.outputLatency;
		const output = Number.isFinite(reported) ? Math.max(reported, this.#outputLatency) : this.#outputLatency;
		const delay = 1000 * (base + output + TRACKTION_BLOCK_FRAMES / context.sampleRate);
		await new Promise<void>((resolve) => { setTimeout(resolve, Math.ceil(delay)); });
		if (this.#node !== node) return false;
		void this.stop().catch(() => undefined);
		return true;
	}

	async close(reason?: Error): Promise<void> {
		this.#disconnect();
		const context = this.#context;
		const borrowed = this.#borrowedContext;
		const preparing = this.#preparing;
		this.#context = undefined;
		this.#outputLatency = 0;
		this.#preparing = undefined;
		preparing?.abort.abort(reason);
		if (context && !borrowed) await context.close();
	}
}

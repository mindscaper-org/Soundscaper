/* SPDX-License-Identifier: AGPL-3.0-only */

import type { RecordingHardwareInput } from '../common/editor/controller/recording/recording-capture-pool-binding.ts';
import type { EnginePublicApi } from '../common/editor/engine/public-api.ts';
import { createNativeDeviceIoWorkletNode } from '../common/editor/native-device-io-worklet-node.js';
import { RECORDING_CHANNEL_COUNT_MAXIMUM, requestHardwareInput } from '../common/editor/recording-inputs.js';
import { acquireSoundscaperNativeAudioCapture, claimSoundscaperNativeAudioCapture } from '../common/editor/soundscaper-native-audio-capture.ts';
import { TRACKTION_MAX_INPUT_SAMPLES, type TracktionDesktopLiveInput, type TracktionLiveInputPacket } from './tracktion-live-input-contract.ts';

const generation = 1;
const credits = 4;
const waitForPacket = () => new Promise<void>((resolve) => { setTimeout(resolve, 4); });

type ReleaseInput = () => Promise<void>;
type InputNode = Awaited<ReturnType<typeof createNativeDeviceIoWorkletNode>>;
type CaptureCredit = Readonly<{ packetId: number; sequence: number; startFrame: number; channels: Float32Array[] }>;

export function createTracktionDesktopRecordingInput(getEngine: () => Pick<EnginePublicApi, 'getAudioContext'>): RecordingHardwareInput | undefined {
	const target = globalThis as typeof globalThis & { soundscaperTracktion?: TracktionDesktopLiveInput };
	const bridge = target.soundscaperTracktion;
	if (!bridge?.openCapture) return undefined;
	const leases = new WeakMap<MediaStream, ReleaseInput>();
	let attached: Readonly<{ stream: MediaStream; context: AudioContext; release: ReleaseInput }> | undefined;
	return {
		async request(options) {
			if (options.deviceId && options.deviceId !== 'default') return await requestHardwareInput(options);
			const context = await getEngine().getAudioContext({ sampleRate: options.sampleRate });
			if (!(context instanceof AudioContext)) throw new Error('Tracktion capture requires the editor audio context.');
			if (attached?.context === context && attached.stream.getAudioTracks().some((track) => track.readyState === 'live')) {
				return attached.stream;
			}
			await attached?.release();
			const id = crypto.randomUUID().replaceAll('-', '');
			const { channelCount, sampleRate } = await bridge.openCapture({ id, channelCount: RECORDING_CHANNEL_COUNT_MAXIMUM,
				sampleRate: context.sampleRate });
			let route: Awaited<ReturnType<typeof connectInput>> | undefined;
			try {
				if (sampleRate !== context.sampleRate) throw new Error('The Tracktion input clock does not match the editor.');
				route = await connectInput(bridge, id, context, channelCount);
				const claim = claimSoundscaperNativeAudioCapture({ sessionId: id, context, node: route.node, channelCount, sampleRate });
				claim.activate();
				const stream = acquireSoundscaperNativeAudioCapture({ channelCount, sampleRate });
				if (!stream) throw new Error('Tracktion did not provide a live input lease.');
				const releaseRoute = route;
				let releasePromise: Promise<void> | undefined;
				const release = () => {
					if (attached?.release === release) attached = undefined;
					leases.delete(stream);
					return releasePromise ??= releaseRoute.close().finally(() => claim.revoke('closed'));
				};
				attached = { stream, context, release };
				leases.set(stream, release);
				route.onLoss(() => { void release().catch(console.error); });
				return stream;
			} catch (error) {
				if (route) await route.close();
				else await bridge.closeCapture(id);
				throw error;
			}
		},
		release(stream) { void leases.get(stream)?.().catch(console.error); },
	};
}

async function connectInput(bridge: TracktionDesktopLiveInput, id: string, context: AudioContext, channelCount: number) {
	const periodFrames = Math.min(1024, Math.floor(TRACKTION_MAX_INPUT_SAMPLES / channelCount / 128) * 128);
	const link = new MessageChannel();
	let onLoss: (() => void) | undefined;
	let endpoint: InputNode | undefined;
	let stopped = false;
	let ending = false;
	let lost = false;
	let pumping = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let acknowledge!: () => void;
	let refuse!: (error: Error) => void;
	const ready = new Promise<void>((resolve, reject) => { acknowledge = resolve; refuse = reject; });
	const queue: CaptureCredit[] = [];
	const keepAlive = context.createGain();
	keepAlive.gain.value = 0;

	function notifyLoss(): void {
		lost = true;
		refuse(new Error('Tracktion could not keep the audio input open.'));
		onLoss?.();
	}

	async function close(): Promise<void> {
		if (stopped) return;
		stopped = true;
		clearTimeout(timer);
		link.port1.close();
		link.port2.close();
		endpoint?.dispose();
		keepAlive.disconnect();
		await bridge.closeCapture(id);
	}

	function postAudio(credit: CaptureCredit, packet: TracktionLiveInputPacket): void {
		const samples = new DataView(packet.data);
		for (let channel = 0; channel < channelCount; channel++) {
			const plane = credit.channels[channel]!;
			for (let frame = 0; frame < packet.frames; frame++) {
				plane[frame] = samples.getFloat32(4 * (frame * channelCount + channel), true);
			}
		}
		link.port1.postMessage({ ...credit, protocolVersion: 1, kind: 'audio', generation,
			status: packet.ended ? 'device-unavailable' : 'ok', framesTransferred: packet.frames });
	}

	async function pump(): Promise<void> {
		if (stopped || ending || pumping) return;
		pumping = true;
		try {
			while (!stopped && queue.length) {
				const packet = await bridge.readCapture({ id, frames: periodFrames });
				if (stopped) return;
				if (!packet.frames && !packet.ended) { await waitForPacket(); continue; }
				const credit = queue.shift()!;
				if (packet.frame !== credit.startFrame) throw new Error('Tracktion input packet arrived out of order.');
				postAudio(credit, packet);
				if (packet.ended) { ending = true; return; }
				acknowledge();
			}
		} catch {
			if (!stopped) {
				ending = true;
				if (queue.length) {
					postAudio(queue[0]!, { frame: queue[0]!.startFrame, frames: 0, ended: true, data: new ArrayBuffer(0) });
				} else notifyLoss();
			}
		} finally { pumping = false; }
	}

	try {
		endpoint = await createNativeDeviceIoWorkletNode(context, { direction: 'input', channelCount,
			periodFrames, queueCapacity: credits, onClose: notifyLoss, onFault: notifyLoss });
		link.port1.onmessage = ({ data }: MessageEvent<unknown>) => {
			if (!isCaptureCredit(data) || queue.length >= credits || stopped || ending) return;
			queue.push(data);
			void pump().catch(notifyLoss);
		};
		endpoint.attach(link.port2, { generation });
		endpoint.node.connect(keepAlive);
		keepAlive.connect(context.destination);
		timer = setTimeout(() => refuse(new Error('Tracktion did not receive audio from the selected input.')), 5_000);
		await ready;
		return { node: endpoint.node as AudioWorkletNode, close, onLoss(listener: () => void) {
			onLoss = listener;
			if (lost) listener();
		} };
	} catch (error) {
		await close();
		throw error;
	} finally { clearTimeout(timer); }
}

function isCaptureCredit(value: unknown): value is CaptureCredit {
	if (!value || typeof value !== 'object' || !('kind' in value) || value.kind !== 'capture-credit') return false;
	return 'generation' in value && value.generation === generation && 'sequence' in value && 'startFrame' in value
		&& 'packetId' in value && 'channels' in value && Array.isArray(value.channels);
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import { randomUUID } from 'node:crypto';
import { readClosedDomainRecord } from '../src/common/foundation/closed-domain-value.ts';
import { readNativePluginParameterDescriptors, readNativePluginParameterValue } from '../src/common/editor/native-plugin-parameters.ts';
import type { NativeMainMessagePort } from './native-audio-helper-adapter.ts';
import type { NativePluginPersistentSession } from './native-plugin-helper-adapter.ts';
import type { TracktionProfessionalEffectInstance } from './tracktion-plugin-library.ts';

type PendingRequest = Readonly<{
	id: string;
	resolve: (reply: unknown) => void;
	reject: (error: Error) => void;
	timer: ReturnType<typeof setTimeout>;
}>;

/** Keep the supervised audio and editor RPC port in trusted main. */
export async function openTracktionProfessionalEffect(session: NativePluginPersistentSession, savedState?: Uint8Array): Promise<TracktionProfessionalEffectInstance | null> {
	let port: NativeMainMessagePort;
	try { port = claimControlPort(session); }
	catch (error) { await session.close(); throw error; }
	let pending: PendingRequest | undefined;
	let closed = false;
	let sequence = 0;
	let closing: Promise<void> | undefined;
	const listener = (event: unknown) => {
		const value = event && typeof event === 'object' && 'data' in event ? event.data : event;
		const request = pending;
		if (request && value && typeof value === 'object' && 'requestId' in value && request.id === value.requestId) {
			pending = undefined;
			clearTimeout(request.timer);
			request.resolve(value);
			return;
		}
		stop(new Error('The isolated professional effect sent an unexpected response.'));
	};

	function stop(error: Error): void {
		if (closed) return;
		closed = true;
		if (pending) {
			clearTimeout(pending.timer);
			pending.reject(error);
			pending = undefined;
		}
		if (port.off) port.off('message', listener);
		else port.onmessage = null;
		port.close();
	}

	function close(): Promise<void> {
		stop(new Error('The isolated professional effect was closed.'));
		closing ??= session.close();
		return closing;
	}

	function request(kind: string, fields: Record<string, unknown> = {}): Promise<unknown> {
		if (closed || pending) return Promise.reject(new Error('The isolated professional effect control is unavailable.'));
		const id = 'tracktion-' + String(++sequence);
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => stop(new Error('The isolated professional effect did not respond.')), 5_000);
			timer.unref();
			pending = { id, resolve, reject, timer };
			try { port.postMessage({ protocolVersion: 1, kind, requestId: id, ...fields }); }
			catch (error) { stop(error instanceof Error ? error : new Error('The isolated professional effect disconnected.')); }
		});
	}

	async function topologyIsStereo(): Promise<boolean> {
		const topology = readClosedDomainRecord(await request('topology'), 'Tracktion effect topology', [
			'protocolVersion', 'kind', 'requestId', 'inputChannels', 'outputChannels',
		]);
		return topology.protocolVersion === 1 && topology.kind === 'topology'
			&& topology.inputChannels === 2 && topology.outputChannels === 2;
	}

	async function readLatency(): Promise<number> {
		const latency = readClosedDomainRecord(await request('latency'), 'Tracktion effect latency',
			['protocolVersion', 'kind', 'requestId', 'reportedLatencyFrames']);
		const frames = latency.reportedLatencyFrames;
		if (latency.protocolVersion !== 1 || latency.kind !== 'latency' || typeof frames !== 'number'
			|| !Number.isSafeInteger(frames) || frames < 0 || frames > 1_048_576) throw new Error('The isolated Tracktion effect returned invalid latency.');
		return frames;
	}

	async function saveState(): Promise<Uint8Array> {
		const reply = readClosedDomainRecord(await request('save-state'), 'Tracktion captured effect state',
			['protocolVersion', 'kind', 'requestId', 'bytes', 'authentication']);
		if (reply.protocolVersion !== 1 || reply.kind !== 'state') throw new Error('The isolated Tracktion effect did not save its state.');
		return session.authenticateState(reply);
	}

	async function captureState() {
		if (!await topologyIsStereo()) throw new Error('The updated effect no longer exposes a stereo instance.');
		return { bytes: await saveState(), latencyFrames: await readLatency() };
	}

	async function vendorCommand(kind: 'open-vendor-ui' | 'close-vendor-ui', windowHandleId: string): Promise<boolean> {
		const reply = readClosedDomainRecord(await request(kind, { windowHandleId }), 'Tracktion vendor window',
			['protocolVersion', 'kind', 'requestId', 'status']);
		if (reply.protocolVersion === 1 && reply.kind === 'vendor-ui') {
			if (reply.status === 'refused') return false;
			if (reply.status === (kind === 'open-vendor-ui' ? 'opened' : 'closed')) return true;
		}
		throw new Error('The isolated Tracktion effect returned an invalid vendor window reply.');
	}

	async function describeParameters() {
		const reply = readClosedDomainRecord(await request('parameters'), 'Tracktion effect parameters',
			['protocolVersion', 'kind', 'requestId', 'parameters']);
		const parameters = readNativePluginParameterDescriptors(reply.parameters);
		if (reply.protocolVersion !== 1 || reply.kind !== 'parameters' || !parameters) throw new Error('The isolated Tracktion effect returned invalid parameters.');
		return parameters;
	}

	async function parameterValue(kind: 'parameter-get' | 'parameter-set', index: number, value?: number) {
		const reply = readClosedDomainRecord(await request(kind, { index, ...(value !== undefined && { value }) }),
			'Tracktion effect parameter value', ['protocolVersion', 'kind', 'requestId', 'index', 'value']);
		if (reply.protocolVersion !== 1 || reply.kind !== 'parameter-value' || reply.index !== index) {
			throw new Error('The isolated Tracktion effect returned the wrong parameter.');
		}
		return readNativePluginParameterValue(reply.value);
	}

	try {
		if (port.on) port.on('message', listener);
		else port.onmessage = listener;
		void session.closed.then(
			() => stop(new Error('The isolated professional effect stopped.')),
			() => stop(new Error('The isolated professional effect failed.')),
		);
		if (savedState) {
			const restored = readClosedDomainRecord(await request('load-state', { bytes: savedState }), 'Tracktion effect state response',
				['protocolVersion', 'kind', 'requestId']);
			if (restored.protocolVersion !== 1 || restored.kind !== 'state-loaded') throw new Error('The isolated Tracktion effect did not restore its saved state.');
		}
		if (!await topologyIsStereo()) {
			await close();
			return null;
		}
		const latencyFrames = savedState ? await readLatency() : session.reportedLatencyFrames;
		return {
			latencyFrames,
			saveState,
			async openVendorWindow() {
				const capabilities = readClosedDomainRecord(await request('capabilities'), 'Tracktion effect capabilities',
					['protocolVersion', 'kind', 'requestId', 'parameterCount', 'hasVendorUi']);
				if (capabilities.protocolVersion !== 1 || capabilities.kind !== 'capabilities' || typeof capabilities.hasVendorUi !== 'boolean') {
					throw new Error('The isolated Tracktion effect returned invalid capabilities.');
				}
				if (!capabilities.hasVendorUi) return null;
				const capability = session.vendorWindowCapability(randomUUID());
				if (!await vendorCommand('open-vendor-ui', capability)) return null;
				return async () => {
					if (!await vendorCommand('close-vendor-ui', capability)) throw new Error('The isolated Tracktion effect did not close its vendor window.');
					return await captureState();
				};
			},
			async readParameters(signal) {
				const descriptions = await describeParameters();
				const parameters = [];
				for (const descriptor of descriptions) {
					signal.throwIfAborted();
					parameters.push({ ...descriptor, value: await parameterValue('parameter-get', descriptor.index) });
				}
				return parameters;
			},
			async updateParameters(changes, signal) {
				const descriptors = await describeParameters();
				for (const { index, value } of changes) {
					const descriptor = descriptors[index];
					if (!descriptor || value < descriptor.minimumValue || value > descriptor.maximumValue) {
						throw new RangeError('A changed Tracktion effect parameter is outside its range.');
					}
				}
				for (const { index, value } of changes) {
					signal.throwIfAborted();
					await parameterValue('parameter-set', index, value);
				}
				signal.throwIfAborted();
				return await captureState();
			},
			async process(input, output) {
				const frameCount = input[0].length;
				const sampleBlock = await request('process', { input, output, frameCount });
				const reply = readClosedDomainRecord(sampleBlock, 'Tracktion professional effect result', [
					'protocolVersion', 'kind', 'requestId', 'frameCount', 'input', 'output', 'reportedLatencyFrames',
				]);
				if (reply.protocolVersion !== 1 || reply.kind !== 'processed' || reply.frameCount !== frameCount
					|| reply.reportedLatencyFrames !== latencyFrames || !Array.isArray(reply.output) || reply.output.length !== 2
					|| !reply.output.every((plane) => plane instanceof Float32Array && plane.length === frameCount)) {
					throw new Error('The isolated professional effect changed its latency or returned malformed audio.');
				}
				output[0].set(reply.output[0]);
				output[1].set(reply.output[1]);
			},
			close,
		};
	} catch (error) {
		await close();
		throw error;
	}
}

function claimControlPort(session: NativePluginPersistentSession): NativeMainMessagePort {
	let port: NativeMainMessagePort | undefined;
	session.transferTo({ postMessage(_channel, _message, [control]) { port = control; } });
	if (!port) throw new Error('The isolated professional effect omitted its RPC port.');
	return port;
}

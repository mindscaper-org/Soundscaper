/* SPDX-License-Identifier: AGPL-3.0-only */
import { readFile } from 'node:fs/promises';
import { amrProfile, isAmrFormat, type AmrFormat } from '../src/common/editor/amr/amr-profile.ts';
import { amrStorageFrameBytes, amrStorageHeader, inspectAmrStorage, readAmrStorageFrame } from '../src/common/editor/amr/amr-storage.ts';
import type { DesktopCodecTarget } from '../src/common/editor/desktop-codec-provider-catalog.ts';
import { loadAuthenticatedBundledAudioCodecRuntime, type AuthenticatedBundledAudioCodecRuntimeLoadOptions } from './authenticated-bundled-audio-codec-runtime-loader.ts';
import { AMR_WASM_BYTES, AMR_WASM_SHA256, createAmrEncodeSession, openBundledAmrWasm } from './bundled-amr-wasm.ts';
import { createIsolatedBundledAudioCodecProvider } from './bundled-audio-codec-provider-catalog.ts';
import { createBundledAudioCodecRuntimeSupport } from './bundled-audio-codec-runtime-support.ts';
import type { DesktopAudioCodecProviderExecutionResult, DesktopAudioCodecProviderRuntime } from './desktop-audio-codec-broker.ts';
import type { DesktopAudioCodecRequest } from './desktop-audio-codec-operation-contract.ts';

import { LARGE_AUDIO_PCM_CHUNK_FRAMES } from '../src/common/editor/large-audio-policy.ts';

const support = createBundledAudioCodecRuntimeSupport('AMR');
const payloadUrl = new URL('../src/common/editor/amr/amr.wasm', import.meta.url);
const supported = Object.freeze({ disposition: 'supported', reason: null } as const);
const rejected = Object.freeze({ disposition: 'rejected', reason: 'Expected a complete single-channel AMR file of the selected type within the PCM limit.' } as const);

export async function loadBundledAmrAudioCodecRuntime(options: AuthenticatedBundledAudioCodecRuntimeLoadOptions<DesktopCodecTarget>) {
	return await loadAuthenticatedBundledAudioCodecRuntime(options, {
		codecLabel: 'AMR', admitTarget: support.admitTarget,
		expectedByteLength: AMR_WASM_BYTES, expectedSha256: AMR_WASM_SHA256,
		readPayload: async () => await readFile(payloadUrl), instantiate: openBundledAmrWasm, createCodec: codec => codec,
		verifyCanary(codec) {
			for (const format of ['amr-nb', 'amr-wb'] as const) {
				const profile = amrProfile(format);
				const samples = profile.sampleRates[0] / 50;
				const pcm = new Float32Array(samples);
				for (let index = 0; index < samples; index += 1) pcm[index] = Math.sin(index * 0.13) * 0.5;
				const encoded = encodeAmr(codec, format, new Uint8Array(pcm.buffer), profile.defaultBitrate, 1024);
				const decoded = decodeAmr(codec, format, encoded, samples * 4);
				if (decoded.decodedGeometry.frameCount !== samples || !new Float32Array(decoded.output.buffer).some(sample => sample !== 0)) {
					throw new Error('The AMR payload failed its canary.');
				}
			}
		},
		createRuntime(target, codec, yieldControl) {
			return Object.freeze({
				provider: createIsolatedBundledAudioCodecProvider('amr', target),
				async preflightRequest(request: DesktopAudioCodecRequest) {
					if (!isAmrFormat(request.format)) return rejected;
					if (request.operation === 'audio-decode') {
						try { admittedAmr(request.format, request.input, request.maximumOutputBytes); }
						catch { return rejected; }
					}
					return supported;
				},
				async execute(request: DesktopAudioCodecRequest, { signal }: { signal?: AbortSignal }): Promise<DesktopAudioCodecProviderExecutionResult> {
					const { format, input, maximumOutputBytes } = request;
					if (!isAmrFormat(format)) return support.failure('security-failed', 'Unexpected AMR format.');
					await yieldControl();
					support.throwIfAborted(signal);
					try {
						if (request.operation === 'audio-decode') return decodeAmr(codec, format, input, maximumOutputBytes);
						if (!('bitrateKbps' in request.settings)) throw new TypeError('AMR requires a speech bitrate.');
						const output = encodeAmr(codec, format, input, request.settings.bitrateKbps, maximumOutputBytes);
						return Object.freeze({ status: 'executed' as const, output });
					} catch {
						return support.failure('result-failed', 'The AMR data failed codec validation or exceeded the output limit.');
					}
				},
			} satisfies DesktopAudioCodecProviderRuntime);
		},
	});
}

type Codec = Awaited<ReturnType<typeof openBundledAmrWasm>>;

function encodeAmr(codec: Codec, format: AmrFormat, input: Uint8Array, bitrateKbps: number, maximum: number) {
	const profile = amrProfile(format);
	const mode = profile.bitrates.indexOf(bitrateKbps);
	const pcmFrameBytes = profile.sampleRates[0] / 50 * 4;
	if (mode < 0 || !input.byteLength || input.byteLength % 4) throw new RangeError('Invalid AMR encode input.');
	const header = amrStorageHeader(format);
	const packetSize = amrStorageFrameBytes(format, mode);
	const length = header.length + Math.ceil(input.byteLength / pcmFrameBytes) * packetSize;
	if (length > maximum) throw new RangeError('The encoded AMR exceeds its byte limit.');
	const output = new Uint8Array(length);
	const session = createAmrEncodeSession(codec, format, bitrateKbps, input.byteLength / 4);
	const chunkBytes = LARGE_AUDIO_PCM_CHUNK_FRAMES * 4;
	let written = 0;
	try {
		for (let offset = 0; offset < input.byteLength; offset += chunkBytes) {
			const bytes = input.subarray(offset, offset + chunkBytes);
			const encoded = session.write(bytes, bytes.byteLength / 4);
			output.set(encoded, written);
			written += encoded.length;
		}
		output.set(session.finish().bytes, written);
	} finally { session.close(); }

	return output;
}

function admittedAmr(format: AmrFormat, input: Uint8Array, maximum: number) {
	const pcmFrameBytes = amrProfile(format).sampleRates[0] / 50 * 4;
	const storage = inspectAmrStorage(input, Math.floor(maximum / pcmFrameBytes));
	if (storage.format !== format) throw new RangeError('The AMR storage header does not match the selected codec.');
	return storage;
}

function decodeAmr(codec: Codec, format: AmrFormat, input: Uint8Array, maximum: number) {
	const storage = admittedAmr(format, input, maximum);
	const { sampleRate, samplesPerFrame } = storage;
	const frameCount = storage.frameCount * samplesPerFrame;
	const pcm = new Float32Array(frameCount);
	codec.open(format, false);
	try {
		for (let offset = storage.headerBytes, written = 0; offset < input.byteLength; written += samplesPerFrame) {
			const size = readAmrStorageFrame(input, offset, format)!;
			codec.decode(input.subarray(offset, offset + size), pcm.subarray(written, written + samplesPerFrame), samplesPerFrame);
			offset += size;
		}
	} finally { codec.close(); }
	return Object.freeze({ status: 'executed' as const, output: new Uint8Array(pcm.buffer),
		decodedGeometry: { sampleRate, channelCount: 1, frameCount } });
}

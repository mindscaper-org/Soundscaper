/* SPDX-License-Identifier: AGPL-3.0-only */
import { readFile } from 'node:fs/promises';
import { AC3_ENCODER_DELAY, AC3_FRAME_SAMPLES, inspectAc3Stream, readAc3Syncframe } from '../src/common/editor/ac3/ac3-syncframes.ts';
import type { DesktopCodecTarget } from '../src/common/editor/desktop-codec-provider-catalog.ts';
import { loadAuthenticatedBundledAudioCodecRuntime, type AuthenticatedBundledAudioCodecRuntimeLoadOptions } from './authenticated-bundled-audio-codec-runtime-loader.ts';
import { createIsolatedBundledAudioCodecProvider } from './bundled-audio-codec-provider-catalog.ts';
import { createBundledAudioCodecRuntimeSupport } from './bundled-audio-codec-runtime-support.ts';
import { createAc3EncodeSession, openBundledAc3Wasm, type Ac3EncodeGeometry } from './bundled-ac3-wasm.ts';
import { BUNDLED_AUDIO_CODEC_IDENTITIES } from './bundled-audio-codec-identity.ts';
import type { DesktopAudioCodecProviderRuntime } from './desktop-audio-codec-broker.ts';
import type { DesktopAudioCodecRequest, DesktopAudioEncodeRequest } from './desktop-audio-codec-operation-contract.ts';

const support = createBundledAudioCodecRuntimeSupport('AC-3');
const payloadUrl = new URL('../src/common/editor/ac3/ac3.wasm', import.meta.url);
const supported = Object.freeze({ disposition: 'supported', reason: null } as const);
const rejected = Object.freeze({ disposition: 'rejected', reason: 'The input is not a complete baseline AC-3 stream.' } as const);
const insufficientOutput = Object.freeze({ disposition: 'rejected', reason: 'The AC-3 output exceeds its byte limit.' } as const);

export async function loadBundledAc3AudioCodecRuntime(options: AuthenticatedBundledAudioCodecRuntimeLoadOptions<DesktopCodecTarget>): Promise<DesktopAudioCodecProviderRuntime | null> {
	return await loadAuthenticatedBundledAudioCodecRuntime(options, {
		codecLabel: 'AC-3', admitTarget: support.admitTarget,
		expectedByteLength: 573_184, expectedSha256: BUNDLED_AUDIO_CODEC_IDENTITIES.ac3.wasmSha256,
		readPayload: async () => await readFile(payloadUrl), instantiate: openBundledAc3Wasm, createCodec: (codec) => codec,
		verifyCanary(codec) {
			const geometry = { sampleRate: 48_000, channelCount: 2, bitrateKbps: 192, frameCount: 1 };
			const bytes = encodeAc3(codec, new Uint8Array(8), geometry, 4_096);
			const decoded = decodeAc3(codec, bytes, 16_384);
			if (decoded.decodedGeometry.frameCount !== AC3_FRAME_SAMPLES || decoded.output.byteLength !== AC3_FRAME_SAMPLES * 8) {
				throw new Error('The AC-3 payload failed its canary.');
			}
		},
		createRuntime(target, codec, yieldControl): DesktopAudioCodecProviderRuntime {
			return Object.freeze({
				provider: createIsolatedBundledAudioCodecProvider('ac3', target),
				async preflightRequest(request: DesktopAudioCodecRequest) {
					if (request.format !== 'ac3') return rejected;
					if (request.operation === 'audio-decode') {
						try { inspectAc3Stream(request.input); } catch { return rejected; }
					} else if (minimumAc3Bytes(ac3EncodeGeometry(request)) > request.maximumOutputBytes) return insufficientOutput;
					return supported;
				},
				async execute(request: DesktopAudioCodecRequest, { signal }: { signal?: AbortSignal }) {
					if (request.format !== 'ac3') return support.failure('security-failed', 'Unexpected AC-3 format.');
					await yieldControl();
					support.throwIfAborted(signal);
					try {
						if (request.operation === 'audio-decode') return decodeAc3(codec, request.input, request.maximumOutputBytes);
						const output = encodeAc3(codec, request.input, ac3EncodeGeometry(request), request.maximumOutputBytes);
						return Object.freeze({ status: 'executed' as const, output });
					} catch {
						return support.failure('result-failed', 'The AC-3 data failed codec validation or exceeded the output limit.');
					}
				},
			});
		},
	});
}

type Ac3Codec = Awaited<ReturnType<typeof openBundledAc3Wasm>>;
function ac3EncodeGeometry({ sampleRate, channelCount, settings, input }: Extract<DesktopAudioEncodeRequest, { format: 'ac3' }>): Ac3EncodeGeometry {
	return { sampleRate, channelCount, bitrateKbps: settings.bitrateKbps, frameCount: input.byteLength / (4 * channelCount) };
}

function minimumAc3Bytes({ frameCount, sampleRate, bitrateKbps }: Ac3EncodeGeometry): number {
	const packets = Math.ceil((frameCount + AC3_ENCODER_DELAY) / AC3_FRAME_SAMPLES);
	const minimumPacketBytes = 2 * Math.floor(bitrateKbps * 1000 * AC3_FRAME_SAMPLES / (16 * sampleRate));
	return packets * minimumPacketBytes;
}

function encodeAc3(codec: Ac3Codec, input: Uint8Array, geometry: Ac3EncodeGeometry, maximum: number): Uint8Array<ArrayBuffer> {
	if (minimumAc3Bytes(geometry) > maximum) throw new RangeError(insufficientOutput.reason);
	const session = createAc3EncodeSession(codec, geometry);
	const stride = geometry.channelCount * 4;
	const packets: Uint8Array[] = [];
	let length = 0;
	const append = (bytes: Uint8Array) => {
		if (bytes.byteLength > maximum - length) throw new RangeError('The AC-3 output exceeds its byte limit.');
		packets.push(bytes);
		length += bytes.byteLength;
	};
	try {
		for (let offset = 0; offset < input.byteLength; offset += 16_384 * stride) {
			const packet = input.subarray(offset, offset + 16_384 * stride);
			append(session.write(packet, packet.byteLength / stride));
		}
		append(session.finish().bytes);
		const output = new Uint8Array(length);
		let offset = 0;
		for (const packet of packets) {
			output.set(packet, offset);
			offset += packet.byteLength;
		}
		return output;
	} finally { session.close(); }
}

function decodeAc3(codec: Ac3Codec, input: Uint8Array, maximum: number) {
	const { sampleRate, channelCount, frameCount } = inspectAc3Stream(input);
	const length = frameCount * channelCount * 4;
	if (length > maximum) throw new RangeError('The decoded AC-3 exceeds its PCM byte limit.');
	const output = new Uint8Array(length);
	const pcmPacket = AC3_FRAME_SAMPLES * channelCount * 4;
	codec.open();
	try {
		for (let offset = 0, written = 0; offset < input.byteLength; written += pcmPacket) {
			const { byteLength } = readAc3Syncframe(input, offset)!;
			codec.decode(input.subarray(offset, offset + byteLength), sampleRate, channelCount, output.subarray(written, written + pcmPacket));
			offset += byteLength;
		}
	} finally { codec.close(); }
	return Object.freeze({ status: 'executed' as const, output, decodedGeometry: { sampleRate, channelCount, frameCount } });
}

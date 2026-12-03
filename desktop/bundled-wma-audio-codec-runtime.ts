/* SPDX-License-Identifier: AGPL-3.0-only */

import { readFile } from 'node:fs/promises';

import { LARGE_AUDIO_PCM_CHUNK_FRAMES } from '../src/common/editor/large-audio-policy.ts';
import { assertBundledWmaSource, inspectWmaAsfHeader, UnsupportedWmaProfileError } from '../src/common/editor/wma/wma-asf.ts';
import { openWmaDecodeSession, openWmaEncodeSession, type LoadWmaPayload } from '../src/common/editor/wma/wma-codec.ts';
import { validateWmaOutputBytes } from '../src/common/editor/wma/wma-output-validation.ts';
import { WMA_PAYLOAD_BYTES, WMA_PAYLOAD_SHA256 } from '../src/common/editor/wma/wma-payload-evidence.ts';
import { loadAuthenticatedBundledAudioCodecRuntime, type AuthenticatedBundledAudioCodecRuntimeLoadOptions } from './authenticated-bundled-audio-codec-runtime-loader.ts';
import { createIsolatedBundledAudioCodecProvider } from './bundled-audio-codec-provider-catalog.ts';
import { createBundledAudioCodecRuntimeSupport } from './bundled-audio-codec-runtime-support.ts';
import type { DesktopAudioCodecProviderExecutionResult, DesktopAudioCodecProviderRuntime } from './desktop-audio-codec-broker.ts';
import type { DesktopAudioCodecRequest, DesktopAudioDecodeRequest, DesktopAudioEncodeRequest } from './desktop-audio-codec-operation-contract.ts';
import type { DesktopCodecTarget } from '../src/common/editor/desktop-codec-provider-catalog.ts';

const support = createBundledAudioCodecRuntimeSupport('WMA');
const wasmUrl = new URL('../src/common/editor/wma/wma.wasm', import.meta.url);

export async function loadBundledWmaAudioCodecRuntime(options: AuthenticatedBundledAudioCodecRuntimeLoadOptions<DesktopCodecTarget>): Promise<DesktopAudioCodecProviderRuntime | null> {
	return loadAuthenticatedBundledAudioCodecRuntime(options, {
		codecLabel: 'WMA', admitTarget: support.admitTarget,
		expectedByteLength: WMA_PAYLOAD_BYTES, expectedSha256: WMA_PAYLOAD_SHA256,
		readPayload: async () => readFile(wasmUrl),
		instantiate: async bytes => bytes, createCodec: bytes => () => Promise.resolve(bytes),
		verifyCanary, createRuntime,
	});
}

function createRuntime(target: DesktopCodecTarget, load: LoadWmaPayload): DesktopAudioCodecProviderRuntime {
	const provider = createIsolatedBundledAudioCodecProvider('wma', target);
	return Object.freeze({
		provider,
		async preflightRequest(request: DesktopAudioCodecRequest, { signal }: { signal?: AbortSignal }) {
			signal?.throwIfAborted();
			if (request.format !== 'wma') return { disposition: 'rejected' as const, reason: 'Invalid WMA operation.' };
			if (request.operation !== 'audio-decode') return { disposition: 'supported' as const, reason: null };
			try {
				const source = inspectWmaAsfHeader(request.input, request.input.byteLength);
				assertBundledWmaSource(source);
				const bytes = source.durationSeconds * source.sampleRate * source.channelCount * 4;
				if (source.tag === 0x161 && bytes > request.maximumOutputBytes) {
					return { disposition: 'unsupported' as const, reason: 'This WMA v2 file exceeds the bundled PCM bound.' };
				}
				return { disposition: 'supported' as const, reason: null };
			} catch (error) {
				return { disposition: error instanceof UnsupportedWmaProfileError ? 'unsupported' as const : 'rejected' as const,
					reason: error instanceof Error ? error.message : 'Invalid WMA source.' };
			}
		},
		async execute(request: DesktopAudioCodecRequest, { signal }: { signal?: AbortSignal }) {
			if (request.format !== 'wma') return support.failure('security-failed', 'Invalid WMA operation.');
			try {
				signal?.throwIfAborted();
				if (request.operation === 'audio-decode') return await decode(request, load, signal);
				const output = await encode(request, load, signal);
				return { status: 'executed' as const, output };
			} catch (error) {
				signal?.throwIfAborted();
				return support.failure('execution-failed', error instanceof Error ? error.message : 'The WMA operation failed.');
			}
		},
	});
}

async function decode(request: DesktopAudioDecodeRequest, load: LoadWmaPayload, signal?: AbortSignal): Promise<DesktopAudioCodecProviderExecutionResult> {
	const input = request.input;
	const session = await openWmaDecodeSession(input.byteLength, (offset, length) => input.subarray(offset, offset + length), load);
	try {
		const parts: Uint8Array<ArrayBuffer>[] = [];
		let byteLength = 0;
		for (let pcm = session.read(); pcm; pcm = session.read()) {
			signal?.throwIfAborted();
			byteLength += pcm.byteLength;
			if (byteLength > request.maximumOutputBytes) return support.failure('result-failed', 'The decoded WMA PCM exceeds its output bound.');
			parts.push(new Uint8Array(pcm.buffer));
		}
		if (byteLength === 0) return support.failure('result-failed', 'The WMA file has no decoded samples.');
		const output = joinParts(parts, byteLength);
		const { sampleRate, channelCount } = session;
		return { status: 'executed', output, decodedGeometry: { sampleRate, channelCount, frameCount: byteLength / (channelCount * 4) } };
	} finally { session.close(); }
}

async function encode(request: DesktopAudioEncodeRequest, load: LoadWmaPayload, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
	const { input, channelCount, sampleRate } = request;
	const frameCount = input.byteLength / (channelCount * 4);
	const session = await openWmaEncodeSession({ frameCount, channelCount, sampleRate,
		bitrateKbps: (request.settings as { readonly bitrateKbps: number }).bitrateKbps }, load);
	try {
		const parts: Uint8Array<ArrayBuffer>[] = [];
		let byteLength = 0;
		const add = (bytes: Uint8Array<ArrayBuffer>) => {
			byteLength += bytes.byteLength;
			if (byteLength > request.maximumOutputBytes) throw new RangeError('The WMA export exceeds its output bound.');
			parts.push(bytes);
		};
		for (let start = 0; start < frameCount; start += LARGE_AUDIO_PCM_CHUNK_FRAMES) {
			signal?.throwIfAborted();
			const frames = Math.min(LARGE_AUDIO_PCM_CHUNK_FRAMES, frameCount - start);
			add(session.write(input.subarray(start * channelCount * 4, (start + frames) * channelCount * 4), frames));
		}
		const final = session.finish();
		add(final.bytes);
		const output = joinParts(parts, byteLength);
		output.set(final.prefixPatch, 0);
		validateWmaOutputBytes(output, output.byteLength, { channelCount, sampleRate, frameCount });
		return output;
	} finally { session.close(); }
}

function joinParts(parts: readonly Uint8Array[], length: number): Uint8Array<ArrayBuffer> {
	const output = new Uint8Array(length);
	let offset = 0;
	for (const part of parts) { output.set(part, offset); offset += part.byteLength; }
	return output;
}

async function verifyCanary(load: LoadWmaPayload): Promise<void> {
	const geometry = { sampleRate: 48_000, channelCount: 1 };
	const input = Float32Array.from({ length: 8192 }, (_, index) => 0.125 * Math.sin(index * 0.1));
	const output = await encode({ operation: 'audio-encode', format: 'wma', ...geometry,
		input: new Uint8Array(input.buffer), settings: { bitrateKbps: 128 }, maximumOutputBytes: 65_536 }, load);
	const result = await decode({ operation: 'audio-decode', format: 'wma', channelCount: null, sampleRate: null,
		input: output, settings: { sampleFormat: 'f32le' }, maximumOutputBytes: 65_536 }, load);
	if (result.status !== 'executed' || result.decodedGeometry?.sampleRate !== geometry.sampleRate
		|| result.decodedGeometry.channelCount !== 1 || result.decodedGeometry.frameCount < 6144
		|| !new Float32Array(result.output.buffer as ArrayBuffer).some(sample => Math.abs(sample) > 0.05)) {
		throw new Error('The bundled WMA canary failed.');
	}
}

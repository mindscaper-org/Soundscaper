/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { createAmrEncodeSession, openBundledAmrWasm } from '../desktop/bundled-amr-wasm.ts';
import { createDesktopAudioCodecRuntime } from '../src/common/editor/desktop-audio-codec-runtime.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { validateStreamedAudioOutput } from '../src/common/editor/browser-streamed-audio-output-validation.ts';
import type { DesktopAudioCodecProviderExecutionResult } from '../desktop/desktop-audio-codec-broker.ts';
import { loadBundledAmrAudioCodecRuntime } from '../desktop/bundled-amr-audio-codec-runtime.ts';
import { assertDesktopAudioCodecRequest, createDesktopAudioCodecResult, type DesktopAudioDecodeRequest } from '../desktop/desktop-audio-codec-operation-contract.ts';
import { identifyDesktopAudioInput } from '../src/common/editor/desktop-audio-input-format.ts';
import { inspectAmrStorage, readAmrStorageFrame } from '../src/common/editor/amr/amr-storage.ts';

for (const [format, sampleRate, bitrates] of [
	['amr-nb', 8_000, [4.75, 12.2]], ['amr-wb', 16_000, [6.6, 23.85]],
] as const) test(`${format} encodes standard storage frames and decodes at its native rate`, async () => {
	const runtime = await loadBundledAmrAudioCodecRuntime({ target: 'linux-x64' });
	assert.ok(runtime);
	const samples = sampleRate / 50;
	const pcm = Float32Array.from({ length: samples * 10 + 1 }, (_, index) => 0.4 * Math.sin(index * 2 * Math.PI * 303 / sampleRate));
	for (const bitrateKbps of bitrates) {
		const encode = { operation: 'audio-encode', format, sampleRate, channelCount: 1,
			input: new Uint8Array(pcm.buffer), settings: { bitrateKbps }, maximumOutputBytes: 4096 } as const;
		assertDesktopAudioCodecRequest(encode);
		assert.throws(() => assertDesktopAudioCodecRequest({ ...encode, sampleRate: 48_000 }));
		assert.throws(() => assertDesktopAudioCodecRequest({ ...encode, channelCount: 2 }));
		assert.throws(() => assertDesktopAudioCodecRequest({ ...encode, settings: { bitrateKbps: 32 } }));
		const encoded: DesktopAudioCodecProviderExecutionResult = await runtime.execute(encode, {});
		assert.ok(encoded.status === 'executed');
		const storage = inspectAmrStorage(encoded.output);
		assert.equal(storage.format, format);
		assert.equal(storage.frameCount, 11);
		const file: File = new File([Uint8Array.from(encoded.output)], 'speech.amr');
		assert.equal(identifyDesktopAudioInput(file, encoded.output, undefined), format);

		const decode: DesktopAudioDecodeRequest = { operation: 'audio-decode', format, input: encoded.output,
			sampleRate: null, channelCount: null, settings: { sampleFormat: 'f32le' }, maximumOutputBytes: samples * 11 * 4 } as const;
		const decoded: DesktopAudioCodecProviderExecutionResult = await runtime.execute(decode, {});
		assert.ok(decoded.status === 'executed');
		assert.deepEqual(decoded.decodedGeometry, { sampleRate, channelCount: 1, frameCount: samples * 11 });
		const audio: Float32Array = new Float32Array(Uint8Array.from(decoded.output).buffer);
		assert.ok(audio.every(Number.isFinite));
		assert.ok(audio.some(value => Math.abs(value) > 0.1));
		const oversized = await runtime.execute({ ...decode, maximumOutputBytes: decode.maximumOutputBytes - 1 }, {});
		assert.ok(oversized.status === 'failed');
		assert.equal(oversized.reason, 'result-failed');
		assert.equal((await runtime.preflightRequest({ ...decode, input: encoded.output.subarray(0, -1) })).disposition, 'rejected');
		const wrong = format === 'amr-nb' ? 'amr-wb' : 'amr-nb';
		assert.equal((await runtime.preflightRequest({ ...decode, format: wrong })).disposition, 'rejected');
	}
});

test('AMR storage distinguishes no-data, speech-lost and reserved frame types', () => {
	assert.equal(readAmrStorageFrame(Uint8Array.of(0x7c), 0, 'amr-nb'), 1);
	assert.equal(readAmrStorageFrame(Uint8Array.of(0x74), 0, 'amr-nb'), null);
	assert.equal(readAmrStorageFrame(Uint8Array.of(0x74), 0, 'amr-wb'), 1);
	assert.equal(readAmrStorageFrame(Uint8Array.of(0x7d), 0, 'amr-wb'), null);
});

test('desktop WAV staging exports fractional bitrate and reimports the wideband file by its header', async () => {
	const provider = await loadBundledAmrAudioCodecRuntime({ target: 'linux-x64' });
	assert.ok(provider);
	const runtime = createDesktopAudioCodecRuntime({
		capabilities: query => ({ schemaVersion: 2, capabilities: query.operations.map(tuple => ({
			...tuple, available: true, provider: 'bundled', reason: null,
		})) }),
		cancel: () => undefined,
		async execute(request) {
			const result = await provider.execute(request, {});
			assert.ok(result.status === 'executed');
			return createDesktopAudioCodecResult(request, result.output, result.decodedGeometry);
		},
	});
	const wave = encodeWav([new Float32Array(321), new Float32Array(321)], { sampleRate: 16_000 });
	const result = await runtime.encode(wave, 'amr-wb', { bitRate: 8.85, channelMapping: 'mono' });
	assert.equal(result.extension, '.awb');
	assert.equal(result.mimeType, 'audio/amr-wb');
	assert.ok(result.bytes);
	assert.equal((result.bytes[9]! >> 3) & 15, 1);
	const input = new File([Uint8Array.from(result.bytes)], 'wideband.amr', { type: 'audio/amr' });
	const decoded = await runtime.decode(input);
	assert.equal(decoded.sampleRate, 16_000);
	assert.equal(decoded.originalSampleRate, 16_000);
	assert.deepEqual(decoded.channels.map(channel => channel.length), [640]);
});

test('AMR streaming retains state across packet boundaries and validates the finished file', async () => {
	const wasm = await readFile(new URL('../src/common/editor/amr/amr.wasm', import.meta.url));
	const codec = await openBundledAmrWasm(wasm);
	const pcm = Float32Array.from({ length: 701 }, (_, frame) => Math.sin(frame * 0.1) / 2);
	const bytes = new Uint8Array(pcm.buffer);
	const format = 'amr-wb';
	const bitrateKbps = 14.25;
	const session = createAmrEncodeSession(codec, format, bitrateKbps, pcm.length);
	try {
		const first = session.write(bytes.subarray(0, 4), 1);
		assert.equal(first.length, 9);
		const second = session.write(bytes.subarray(4, 1600), 399);
		const third = session.write(bytes.subarray(1600), 301);
		const final = session.finish();
		assert.equal(final.prefixPatch.length, 0);
		const published = new Blob([first, second, third, final.bytes]);
		const expected = { format, frameCount: pcm.length, channelCount: 1, sampleRate: 16_000, settings: { bitrateKbps } } as const;
		await validateStreamedAudioOutput(published, expected);
		const provider = await loadBundledAmrAudioCodecRuntime({ target: 'linux-x64' });
		assert.ok(provider);
		const single = await provider.execute({ operation: 'audio-encode', format, input: bytes,
			settings: { bitrateKbps }, sampleRate: 16_000, channelCount: 1, maximumOutputBytes: 4096 }, {});
		assert.ok(single.status === 'executed');
		assert.deepEqual(new Uint8Array(await published.arrayBuffer()), single.output);
		await assert.rejects(() => validateStreamedAudioOutput(published.slice(0, -1), expected), /admitted format/u);
	} finally { session.close(); }
});

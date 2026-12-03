/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { loadBundledAc3AudioCodecRuntime } from '../desktop/bundled-ac3-audio-codec-runtime.ts';
import type { DesktopAudioCodecProviderExecutionResult } from '../desktop/desktop-audio-codec-broker.ts';
import { deriveDesktopAudioCodecOperation } from '../desktop/desktop-audio-codec-broker.ts';
import { inspectAc3Stream } from '../src/common/editor/ac3/ac3-syncframes.ts';
import { nativeDolbyFixture } from './helpers/dolby-native-audio-fixture.ts';

for (const [sampleRate, channelCount, bitrateKbps] of [[32_000, 1, 96], [44_100, 2, 192], [48_000, 6, 448]] as const) {
	test(`bundled AC-3 encodes and decodes ${sampleRate} Hz / ${channelCount} channels`, async () => {
		const runtime = await loadBundledAc3AudioCodecRuntime({ target: 'linux-x64' });
		assert.ok(runtime);
		const frameCount = 4097;
		const input = Float32Array.from({ length: frameCount * channelCount }, (_, index) => {
			const channel = index % channelCount;
			const frequency = channel === 3 ? 60 : 250 + 70 * channel;
			return 0.1 * Math.sin(2 * Math.PI * frequency * Math.floor(index / channelCount) / sampleRate);
		});
		const encode = { operation: 'audio-encode', format: 'ac3', input: new Uint8Array(input.buffer),
			sampleRate, channelCount, settings: { bitrateKbps }, maximumOutputBytes: 64_000 } as const;
		const encoded = await runtime.execute(encode, { operation: deriveDesktopAudioCodecOperation(encode) }) as DesktopAudioCodecProviderExecutionResult;
		assert.equal(encoded.status, 'executed');
		const stream = inspectAc3Stream(encoded.output, { sampleRate, channelCount, bitrateKbps });
		assert.equal(stream.frameCount, 4608);
		if (channelCount === 6) assert.ok(stream.lfe && stream.audioCodingMode === 7);
		const request = { operation: 'audio-decode', format: 'ac3', input: encoded.output,
			sampleRate: null, channelCount: null, settings: { sampleFormat: 'f32le' }, maximumOutputBytes: 128_000 } as const;
		const decoded = await runtime.execute(request, { operation: deriveDesktopAudioCodecOperation(request) }) as DesktopAudioCodecProviderExecutionResult;
		assert.equal(decoded.status, 'executed');
		assert.deepEqual(decoded.decodedGeometry, { channelCount, sampleRate, frameCount: 4608 });
		const pcm = new Float32Array(decoded.output.slice().buffer);
		for (let channel = 0; channel < channelCount; channel++) {
			let correlation = 0;
			let energy = 0;
			for (let sample = 512; sample < frameCount; sample++) {
				const expected = input[sample * channelCount + channel]!;
				correlation += expected * pcm[(sample + 256) * channelCount + channel]!;
				energy += expected ** 2;
			}
			assert.ok(correlation / energy > 0.75, `Channel ${channel} did not retain its signal.`);
		}
	});
}

test('corrupt AC-3 and E-AC-3 cannot be published as decoded PCM', async () => {
	const runtime = await loadBundledAc3AudioCodecRuntime({ target: 'linux-x64' });
	assert.ok(runtime?.preflightRequest);
	const input = new Uint8Array(await nativeDolbyFixture('ac3').arrayBuffer());
	input[225]! ^= 32;
	const request = { operation: 'audio-decode', format: 'ac3', input, sampleRate: null, channelCount: null,
		settings: { sampleFormat: 'f32le' }, maximumOutputBytes: 64_000 } as const;
	const operation = deriveDesktopAudioCodecOperation(request);
	const corrupt = await runtime.execute(request, { operation }) as DesktopAudioCodecProviderExecutionResult;
	assert.equal(corrupt.status, 'failed');
	const enhanced = new Uint8Array(await nativeDolbyFixture('eac3').arrayBuffer());
	assert.equal((await runtime.preflightRequest({ ...request, input: enhanced }, { operation })).disposition, 'rejected');
});

test('desktop AC-3 refuses an output bound too small for the encoder delay and PCM', async () => {
	const runtime = await loadBundledAc3AudioCodecRuntime({ target: 'linux-x64' });
	assert.ok(runtime?.preflightRequest);
	const request = { operation: 'audio-encode', format: 'ac3', input: new Uint8Array(1536 * 2 * 4),
		sampleRate: 48_000, channelCount: 2, settings: { bitrateKbps: 192 }, maximumOutputBytes: 1535 } as const;
	const operation = deriveDesktopAudioCodecOperation(request);
	assert.equal((await runtime.preflightRequest(request, { operation })).disposition, 'rejected');
	const admitted = { ...request, maximumOutputBytes: 1536 };
	assert.equal((await runtime.preflightRequest(admitted, { operation })).disposition, 'supported');
	const encoded = await runtime.execute(admitted, { operation }) as DesktopAudioCodecProviderExecutionResult;
	assert.equal(encoded.status, 'executed');
	assert.equal(encoded.output.length, 1536);
});

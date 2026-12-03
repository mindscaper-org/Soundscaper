/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createDesktopAudioCodecResult } from '../desktop/desktop-audio-codec-operation-contract.ts';
import { desktopCodecPreloadContext } from './helpers/desktop-codec-preload-context.ts';
import test from 'node:test';

test('preload rejects FFmpeg bitrate clamps and unsupported AAC sample rates before IPC', async () => {
	const fixture = await preload();
	for (const request of [
		encodeRequest('mp3', 8_000, 2, 80),
		encodeRequest('aac-m4a', 8_000, 1, 64),
		encodeRequest('aac-m4a', 192_000, 2, 192),
	]) {
		await assert.rejects(
			() => fixture.bridge.runDesktopAudioCodecOperation(request),
			/desktop audio.*(?:settings|sample rate|PCM geometry|bitrate)/iu,
		);
	}
	assert.equal(fixture.invocations.length, 0);

	await assert.rejects(
		() => fixture.bridge.runDesktopAudioCodecOperation(
			encodeRequest('aac-m4a', 64_000, 2, 192),
		),
		(error) => error === fixture.mainFailure,
	);
	assert.equal(fixture.invocations.length, 1);
	assert.equal(fixture.invocations[0]?.[0], 'soundscaper:v1:codecs:audio:execute');
});

function encodeRequest(format, sampleRate, channelCount, bitrateKbps) {
	return {
		operation: 'audio-encode', format,
		input: new Uint8Array(channelCount * Float32Array.BYTES_PER_ELEMENT),
		sampleRate, channelCount, settings: { bitrateKbps }, maximumOutputBytes: 8_192,
		requestId: `desktop-audio-${'1'.repeat(32)}`,
	};
}

test('preload admits audio import-only formats and refuses them for encoding', async () => {
	const fixture = await preload();
	for (const format of ['dts', 'dtshd', 'matroska', 'matroska-mp3', 'wav-mulaw', 'wav-alaw']) {
		const request = { ...encodeRequest(format, 44_100, 2, 192), operation: 'audio-decode',
			sampleRate: null, channelCount: null, settings: { sampleFormat: 'f32le' } };
		await assert.rejects(() => fixture.bridge.runDesktopAudioCodecOperation(request),
			(error) => error === fixture.mainFailure);
		await assert.rejects(() => fixture.bridge.runDesktopAudioCodecOperation(encodeRequest(format, 44_100, 2, 192)), /codec/iu);
	}
	assert.equal(fixture.invocations.length, 6);
	await assert.rejects(() => fixture.bridge.runDesktopAudioCodecOperation(encodeRequest('wma', 44_100, 2, 128)),
		(error) => error === fixture.mainFailure);
	await assert.rejects(() => fixture.bridge.runDesktopAudioCodecOperation(encodeRequest('wma', 32_000, 2, 128)), /sample rate/iu);
});

test('preload correlates HE-AAC export results with the shared audio request contract', async () => {
	const request = encodeRequest('he-aac-m4a', 48_000, 2, 48);
	const bridge = await desktopCodecPreloadContext((channel, input) => {
		assert.equal(channel, 'soundscaper:v1:codecs:audio:execute');
		assert.deepEqual(input, request);
		return Promise.resolve(createDesktopAudioCodecResult(input, Uint8Array.of(1)));
	});
	const result = await bridge.runDesktopAudioCodecOperation(request);
	assert.equal(result.metadata.format, 'he-aac-m4a');
	assert.equal(result.metadata.fileExtension, '.m4a');
	assert.equal(result.metadata.mimeType, 'audio/mp4');
});

async function preload() {
	const invocations = [];
	const mainFailure = new Error('main witness');
	const bridge = await desktopCodecPreloadContext((channel, value) => {
		invocations.push([channel, value]);
		return Promise.reject(mainFailure);
	});
	return { bridge, invocations, mainFailure };
}

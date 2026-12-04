/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeDesktopAudioCodecRequest } from '../desktop/desktop-audio-codec-operation-contract.ts';
import { buildDesktopAudioFfmpegPlan, deriveDesktopAudioFfmpegCapabilityTuple } from '../desktop/desktop-audio-ffmpeg-plan.ts';
import { parseDesktopAudioFfmpegWaveOutput } from '../desktop/desktop-audio-ffmpeg-wave-output.ts';
import { decodeBrowserMatroskaAudio } from '../src/common/editor/browser-matroska-audio.ts';
import { createDesktopAudioCodecRuntime } from '../src/common/editor/desktop-audio-codec-runtime.ts';
import { identifyDesktopAudioInput } from '../src/common/editor/desktop-audio-input-format.ts';
import { isMatroskaAudioImportCandidate } from '../src/common/editor/matroska-audio-tracks.ts';
import { inspectStreamedAudioImportFile } from '../src/common/editor/streamed-audio-content-admission.ts';
import { decodeMatroskaFixtureWithFfmpeg, matroskaAudioImportFixtures } from './helpers/matroska-audio-import-fixture.ts';

test('desktop MKA import derives its decoder and default stream from the Matroska track table', async () => {
	const cases = [['opus', 'opus', 0, 48_000, 1, 12_000], ['mp3', 'mp3float', 0, 44_100, 1, null],
		['flac', 'flac', 0, 96_000, 1, 24_000], ['defaultPcm', 'pcm_s24le', 1, 96_000, 1, 24_000],
		['aac', 'aac', 0, 44_100, 1, null], ['vorbis', 'vorbis', 0, 44_100, 2, null], ['ac3', 'ac3', 0, 48_000, 1, null]] as const;
	const files = await matroskaAudioImportFixtures();
	for (const [fixture, decoder, stream, sampleRate, channels, frames] of cases) {
		const request = normalizeDesktopAudioCodecRequest({
			operation: 'audio-decode', format: 'matroska', input: new Uint8Array(await files[fixture].arrayBuffer()),
			sampleRate: null, channelCount: null, settings: { sampleFormat: 'f32le' }, maximumOutputBytes: 1024 * 1024,
		});
		assert.equal(deriveDesktopAudioFfmpegCapabilityTuple(request).decoderAnyOf[0], decoder);
		const plan = buildDesktopAudioFfmpegPlan(request);
		const { arguments: args } = plan;
		assert.equal(args[args.indexOf('-map') + 1], `0:a:${stream}`);
		assert.equal(args[args.indexOf('-f') + 1], 'matroska');
		assert.equal(args.slice(0, args.indexOf('-i')).includes('-c:a'), false);
		const output = await decodeMatroskaFixtureWithFfmpeg(request.input, plan);
		const { decodedGeometry } = parseDesktopAudioFfmpegWaveOutput(output, request.maximumOutputBytes);
		assert.equal(decodedGeometry.sampleRate, sampleRate);
		assert.equal(decodedGeometry.channelCount, channels);
		if (frames !== null) assert.equal(decodedGeometry.frameCount, frames);
	}
});

test('the desktop renderer sends genuine MKA to the generic import-only profile', async () => {
	const { opus } = await matroskaAudioImportFixtures();
	const runtime = createDesktopAudioCodecRuntime({
		capabilities() { throw new Error('Decode owns its capability resolution.'); },
		execute(request) {
			assert.equal(request.format, 'matroska');
			throw new RangeError('Observed codec request');
		},
		cancel() {},
	});
	try {
		await assert.rejects(runtime.decode(opus), /Observed codec request/u);
	} finally { runtime.dispose(); }
});

test('a platform codec MIME type cannot bypass the Matroska import route', async () => {
	const { mp3 } = await matroskaAudioImportFixtures();
	assert.equal(await inspectStreamedAudioImportFile(new File([mp3], mp3.name, { type: 'audio/mpeg' })), false);
});

test('audio-only MKV reaches the same selected-track audio path as MKA', async () => {
	const { defaultPcm } = await matroskaAudioImportFixtures();
	const file = new File([defaultPcm], 'recording.mkv', { type: 'video/x-matroska' });
	assert.equal(isMatroskaAudioImportCandidate(file), true);
	assert.equal(identifyDesktopAudioInput(file, new Uint8Array(await file.arrayBuffer()), undefined), 'matroska');
});

test('the desktop compressed import identifies Matroska downloads without a format suffix', async () => {
	const { defaultPcm } = await matroskaAudioImportFixtures();
	const file = new File([defaultPcm], 'recording.bin', { type: 'application/octet-stream' });
	assert.equal(identifyDesktopAudioInput(file, new Uint8Array(await file.arrayBuffer()), undefined), 'matroska');
});

test('a disabled alternative track prevents whole-file native decoding from bypassing the selected track', async () => {
	const { alternateAc3 } = await matroskaAudioImportFixtures();
	const bytes = Buffer.from(await alternateAc3.arrayBuffer());
	const lacing = bytes.indexOf(Buffer.from([0x9c, 0x81, 0x00]));
	assert.ok(lacing > 0 && lacing < bytes.indexOf('A_PCM'));
	bytes[lacing] = 0xb9; // Replace FlagLacing=0 with FlagEnabled=0 on the first track.
	const file = new File([bytes], alternateAc3.name);
	await assert.rejects(decodeBrowserMatroskaAudio(file, {
		decodeNative() { assert.fail('Native decoding cannot be pinned to the enabled AC-3 track.'); },
	}), /cannot decode the selected Matroska audio codec/u);
});

test('a single Matroska track can fall back to the native decoder at the source rate', async () => {
	const { ac3 } = await matroskaAudioImportFixtures();
	const encoded = await ac3.arrayBuffer();
	const result = await decodeBrowserMatroskaAudio(ac3, {
		decodeNative(bytes, rate) {
			assert.deepEqual(new Uint8Array(bytes), new Uint8Array(encoded));
			return Promise.resolve(rate);
		},
	});
	assert.deepEqual(result, { native: 48_000 });
});

test('a single-track Matroska file still admits native decoding when its track table follows container padding', async () => {
	const { ac3 } = await matroskaAudioImportFixtures();
	const bytes = Buffer.from(await ac3.arrayBuffer());
	const segment = bytes.indexOf(Buffer.from([0x18, 0x53, 0x80, 0x67]));
	assert.ok(segment >= 0);
	const segmentBody = segment + 12;
	const header = Buffer.from(bytes.subarray(0, segmentBody));
	header.set([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], segment + 4);
	const padding = Buffer.alloc(1024 * 1024 + 4);
	padding[0] = 0xec;
	padding.writeUIntBE(0x30_0000, 1, 3);
	const recording = new File([header, padding, bytes.subarray(segmentBody)], ac3.name);
	const result = await decodeBrowserMatroskaAudio(recording, { decodeNative: (_encoded, rate) => Promise.resolve(rate) });
	assert.deepEqual(result, { native: 48_000 });
});

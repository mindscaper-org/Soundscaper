/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectAc3Stream, readAc3Syncframe } from '../src/common/editor/ac3/ac3-syncframes.ts';
import { nativeDolbyFixture } from './helpers/dolby-native-audio-fixture.ts';

test('baseline AC-3 geometry comes from complete syncframes and separates E-AC-3', async () => {
	const bytes = new Uint8Array(await nativeDolbyFixture('ac3').arrayBuffer());
	assert.deepEqual(readAc3Syncframe(bytes), {
		byteLength: 768, sampleRate: 48_000, bitrateKbps: 192, channelCount: 2, audioCodingMode: 2, lfe: false,
	});
	assert.equal(inspectAc3Stream(bytes).frameCount, 6_144);
	assert.throws(() => inspectAc3Stream(bytes.subarray(0, -1)), /AC-3/);
	const other = new Uint8Array(await nativeDolbyFixture('eac3').arrayBuffer());
	assert.equal(readAc3Syncframe(other), null);
	assert.throws(() => inspectAc3Stream(other), /AC-3/);
});

test('44.1 kHz AC-3 supports alternating frame sizes at one fixed bitrate', () => {
	const bytes = new Uint8Array(834 + 836);
	bytes.set([11, 119, 0, 0, 64 + 20, 64, 64], 0);
	bytes.set([11, 119, 0, 0, 64 + 21, 64, 64], 834);
	assert.equal(inspectAc3Stream(bytes).frameCount, 3072);
	assert.equal(inspectAc3Stream(bytes).sampleRate, 44_100);
});

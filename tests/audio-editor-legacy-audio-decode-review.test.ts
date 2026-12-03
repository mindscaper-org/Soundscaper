/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createLegacyAudioDecoderOpener, openLegacyAudioDecoder } from '../src/common/editor/legacy-audio/legacy-audio-codec.ts';
import type { LegacyAudioImportFormat } from '../src/common/editor/legacy-audio/legacy-audio-profile.ts';
import { nativeDtsFixture } from './helpers/dts-native-audio-fixture.ts';

const payload = () => readFile(new URL('../src/common/editor/legacy-audio/legacy-audio.wasm', import.meta.url));

test('an invalid decode profile performs no payload load', async () => {
	await assert.rejects(() => openLegacyAudioDecoder(40, 'unknown' as LegacyAudioImportFormat,
		() => assert.fail('Unexpected source read'), () => assert.fail('Unexpected payload load')), /unsupported.*profile/u);
});

test('measuring and replaying a decode authenticates the payload once for isolated decoder instances', async context => {
	const compile = context.mock.method(WebAssembly, 'compile');
	let loads = 0;
	const input = new Uint8Array(100).fill(0x55);
	const open = await createLegacyAudioDecoderOpener(input.byteLength, 'g722',
		(offset, length) => input.subarray(offset, offset + length), () => { loads++; return payload(); });
	const first = await open(), second = await open();
	try {
		assert.notEqual(first, second);
		assert.deepEqual(first.read(), second.read());
		first.close();
		assert.equal(second.read(), null);
		assert.equal(loads, 1);
		assert.equal(compile.mock.callCount(), 1);
	} finally { first.close(); second.close(); }
});

test('desktop-selected little-endian DTS Core produces the same PCM as its big-endian source', async () => {
	const bigEndian = new Uint8Array(await nativeDtsFixture().arrayBuffer());
	const littleEndian = new Uint8Array(bigEndian.length);
	for (let offset = 0; offset < bigEndian.length; offset += 2) {
		littleEndian[offset] = bigEndian[offset + 1]!;
		littleEndian[offset + 1] = bigEndian[offset]!;
	}
	const decode = async (input: Uint8Array) => {
		const decoder = await openLegacyAudioDecoder(input.byteLength, 'dts', (offset, length) => input.subarray(offset, offset + length), payload);
		let frames = 0;
		const digest = createHash('sha256');
		try {
			for (let pcm = decoder.read(); pcm; pcm = decoder.read()) {
				frames += pcm.length / decoder.channelCount;
				digest.update(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
			}
			return { frames, rate: decoder.sampleRate, channels: decoder.channelCount, hash: digest.digest('hex') };
		} finally { decoder.close(); }
	};
	const expected = await decode(bigEndian);
	assert.ok(expected.frames > 0);
	assert.deepEqual(await decode(littleEndian), expected);
});

test('a late source read failure closes the decoder and preserves the original read error', async () => {
	const input = new Uint8Array(2 * 1024 * 1024).fill(0x55);
	const cause = new Error('The selected source disappeared.');
	let unavailable = false;
	const decoder = await openLegacyAudioDecoder(input.byteLength, 'g722', (offset, length) => {
		if (unavailable) throw cause;
		return input.subarray(offset, offset + length);
	}, payload);
	try {
		unavailable = true;
		assert.throws(() => { while (decoder.read()) { /* drain pre-read packets */ } }, error => error === cause);
		assert.throws(() => decoder.read(), /decoder is closed/u);
	} finally { decoder.close(); }
});

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { createAudioSource } from '../src/common/editor/project-media-factory.ts';
import type { StorageRecord } from '../src/common/editor/storage/media-records.ts';
import { openTracktionStoredPcmSource } from '../src/soundscaper/tracktion-stored-media-source.ts';

test('a large stored WAV supplies the requested original stereo chunk without reading its prefix', async () => {
	const source = createAudioSource({ id: 'long', storageKey: 'stored', sampleRate: 48_000,
		channelCount: 2, frameCount: 17_520_003, chunkFrames: 65_536 });
	const record = { id: 'stored', sourceToken: 'current-generation' } satisfies StorageRecord;
	const chunks: number[] = [];
	let releases = 0;
	const pcm = openTracktionStoredPcmSource(source, {
		async openSourceReadSession(key, options) {
			assert.equal(key, source.storageKey);
			assert.equal(options?.expectedSource, record);
			return {
				async chunk(index) {
					chunks.push(index);
					const frames = Math.min(source.chunkFrames, source.frameCount - index * source.chunkFrames);
					return { index, frames, channels: [new Float32Array(frames).fill(.375), new Float32Array(frames).fill(-.25)] };
				},
				async release() { releases++; },
			};
		},
	}, record);
	assert.ok(pcm.byteLength > 128 * 1024 ** 2);
	const header = new Uint8Array(4);
	await pcm.read(0, header);
	assert.equal(new TextDecoder().decode(header), 'RIFF');
	assert.deepEqual(chunks, []);
	const stereo = new Uint8Array(8);
	await pcm.read(pcm.byteLength - stereo.length, stereo);
	const view = new DataView(stereo.buffer);
	assert.equal(view.getFloat32(0, true), .375);
	assert.equal(view.getFloat32(4, true), -.25);
	assert.deepEqual(chunks, [Math.floor((source.frameCount - 1) / source.chunkFrames)]);
	await pcm.close();
	assert.equal(releases, 1);
});

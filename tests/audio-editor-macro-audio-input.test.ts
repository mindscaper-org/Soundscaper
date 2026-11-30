/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createMacroAudioInputResolver } from '../src/common/editor/controller/effects/macro-audio-input-service.ts';
import { createAudioEditorFileService } from '../src/common/editor/file-service.js';

test('a scoped desktop audio picker supplies and releases macro reference media', async () => {
	const descriptor = { id: 'a'.repeat(64), name: 'reference.wav', size: 4, mimeType: 'audio/wav',
		readProfile: 'selected-range-v1', lastModified: 1,
		url: `soundscaper-tracktion-app://bundle/_desktop/read/selected-range-v1/${'a'.repeat(64)}/reference.wav` };
	const reads: string[] = [], released: string[] = [];
	const service = createAudioEditorFileService({ bridge: null, linkedMediaBridge: {
		chooseAudioFiles: async () => [descriptor],
		releaseRead: async (id: string) => { released.push(id); },
	}, fetch: async (url: string) => {
		reads.push(url);
		return new Response(Uint8Array.of(0, 1, 0, 1), { status: 206, headers: {
			'accept-ranges': 'bytes', 'content-range': 'bytes 0-3/4', 'content-length': '4', 'content-type': 'audio/wav',
		} });
	} });
	assert.equal(service.isDesktop, false);
	assert.equal(service.desktopAudioFilesAvailable, true);
	const resolve = createMacroAudioInputResolver(service, async (bytes, sampleRate) => {
		assert.deepEqual([...new Uint8Array(bytes)], [0, 1, 0, 1]);
		return { sampleRate, numberOfChannels: 1, getChannelData: () => new Float32Array(128).fill(.3) };
	});
	const input = await resolve('reference', 48_000, new AbortController().signal);
	assert.equal(input.name, 'reference.wav');
	assert.deepEqual(reads, [descriptor.url]);
	assert.deepEqual(released, [descriptor.id]);
});

test('reference files are picked once per batch, read in bounded slices and decoded at each project rate', async () => {
	let picked = 0, released = 0;
	const sizes: number[] = [], rates: number[] = [];
	const size = 6 * 1024 * 1024;
	const resolve = createMacroAudioInputResolver({ isDesktop: true,
		chooseFiles: async () => { picked += 1; return [{}]; },
		withReadDescriptors: async (_descriptors, _options, consume) => {
			try { return await consume([{ name: 'jingle.wav', size, arrayBuffer: async () => { throw new Error('Whole-file reads forbidden'); },
				slice: (start, end) => ({ arrayBuffer: async () => { sizes.push(end - start); return new ArrayBuffer(end - start); } }),
			}]); } finally { released += 1; }
		},
	}, async (bytes, sampleRate) => {
		rates.push(sampleRate); assert.equal(bytes.byteLength, size);
		return { sampleRate, numberOfChannels: 1, getChannelData: () => new Float32Array(128) };
	});
	await resolve('jingle', 1000, new AbortController().signal);
	await resolve('jingle', 2000, new AbortController().signal);
	assert.equal(picked, 1); assert.equal(released, 1); assert.deepEqual(rates, [1000, 2000]);
	assert.ok(sizes.every(length => length <= 1024 * 1024));
});

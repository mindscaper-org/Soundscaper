/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { stageTracktionPlaybackPcm } from '../desktop/tracktion-playback-pcm.ts';
import { createProjectStore } from '../src/common/editor/storage.js';
import { createScapeArchiveByteSource } from '../src/common/scape/archive-byte-source.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { writeTracktionPlaybackPcm } from '../src/soundscaper/tracktion-playback-pcm.ts';
import { readWavePcm } from './helpers/read-wave-pcm.ts';

async function fixture() {
	const project = createSoundscaperProject({
		sampleRate: 48_000,
		sources: [{ id: 'voice', channelCount: 2, frameCount: 5, sampleRate: 48_000, chunkFrames: 4 }],
		clips: [{ id: 'phrase', sourceId: 'voice', timelineStartFrame: 100, durationFrames: 5 }],
		tracks: [{ id: 'track', clipIds: ['phrase'] }],
	});
	const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: crypto.randomUUID() });
	const left = Float32Array.of(.125, .5, -.25, .75, 1);
	const right = Float32Array.of(-.125, -.5, .25, -.75, -1);
	try {
		const source = project.sources[0]!;
		assert.equal(source.kind, 'audio');
		const writer = await store.beginSourceWrite(source.storageKey, source);
		await writer.write([left.subarray(0, 4), right.subarray(0, 4)]);
		await writer.write([left.subarray(4), right.subarray(4)]);
		await writer.commit();
		const chunks: Uint8Array[] = [];
		let limit = -1;
		await writeTracktionPlaybackPcm(project, store, async byteLength => {
			limit = byteLength;
			return async bytes => { chunks.push(bytes); };
		});
		const bytes = Buffer.concat(chunks);
		assert.equal(bytes.length, limit);
		return { bytes, left, right };
	} finally { await store.close(); }
}

function access(bytes: Uint8Array) {
	return createScapeArchiveByteSource({ size: bytes.length, maximumReadBytes: 37,
		read: ({ offset, length }) => bytes.subarray(offset, offset + length) });
}

test('Tracktion stages the current Edit and exact stereo WAVE from a detached PCM upload', async () => {
	const { bytes, left, right } = await fixture();
	const outputs = new Map<string, Buffer>();
	await stageTracktionPlaybackPcm(access(bytes), {
		async writeFile(path, write) {
			const parts: Uint8Array[] = [];
			await write(async part => { parts.push(part); });
			outputs.set(path, Buffer.concat(parts));
		},
	}, new AbortController().signal, { timelineOnly: true });
	const wave = [...outputs].find(([name]) => name.startsWith('media/'))?.[1];
	assert.ok(wave);
	assert.deepEqual(readWavePcm(wave).channels, [left, right]);
	assert.match(outputs.get('project.tracktionedit')?.toString('utf8') ?? '', /<AUDIOCLIP\b[^>]+source="media\//u);
});

test('Tracktion refuses a truncated or extended detached PCM upload before publishing assets', async () => {
	const { bytes } = await fixture();
	for (const invalid of [bytes.subarray(0, bytes.length - 1), Buffer.concat([bytes, Buffer.of(1)])]) {
		await assert.rejects(stageTracktionPlaybackPcm(access(invalid), {
			async writeFile() { assert.fail('An invalid PCM upload is unpublished'); },
		}, new AbortController().signal, { timelineOnly: true }), /length/u);
	}
});

test('Tracktion checks the authored WAV header and audio samples before publishing its Edit', async () => {
	const { bytes } = await fixture();
	const firstWave = 8 + bytes.readUInt32LE(4);
	const firstSample = bytes.indexOf('data', firstWave, 'ascii') + 8;
	assert.ok(firstSample > firstWave);
	const badHeader = Buffer.from(bytes);
	badHeader[firstWave] = 0;
	const badSample = Buffer.from(bytes);
	badSample.writeFloatLE(NaN, firstSample);
	for (const [invalid, reason] of [[badHeader, /source header/u], [badSample, /non-finite sample/u]] as const) {
		await assert.rejects(stageTracktionPlaybackPcm(access(invalid), {
			async writeFile(path, write) {
				assert.notEqual(path, 'project.tracktionedit');
				await write(async () => {});
			},
		}, new AbortController().signal, { timelineOnly: true }), reason);
	}
});

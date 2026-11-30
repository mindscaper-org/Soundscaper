/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createMidiClip, createMidiTrack } from '../src/common/editor/midi-factory.ts';
import { createProjectStore } from '../src/common/editor/storage.js';
import { createScapeArchiveByteSource } from '../src/common/scape/archive-byte-source.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readTracktionEditorEdit } from '../src/soundscaper/tracktion-editor-edit.ts';
import { stageTracktionPlaybackPcm, writeTracktionPlaybackPcm } from '../src/soundscaper/tracktion-playback-pcm.ts';
import { deferred, settle } from './helpers/async-test-control.ts';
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

test('virtual PCM files use only source identifiers owned by the staged Edit', async () => {
	const { bytes } = await fixture();
	const documentOnly = bytes.subarray(0, 8 + bytes.readUInt32LE(4));
	const written: string[] = [];
	const virtual: Array<{ id: string; path: string; size: number }> = [];
	const output = { async writeFile(path: string) { written.push(path); } };
	const register = (id: string, path: string, size: number) => { virtual.push({ id, path, size }); };
	const signal = new AbortController().signal;
	await assert.rejects(stageTracktionPlaybackPcm(access(documentOnly), output, signal, { timelineOnly: true }, {
		sourceIds: new Set(['voice', 'foreign']), register,
	}), /outside this Edit/u);
	assert.deepEqual(virtual, []);
	assert.deepEqual(written, []);
	await stageTracktionPlaybackPcm(access(documentOnly), output, signal, { timelineOnly: true }, {
		sourceIds: new Set(['voice']), register,
	});
	assert.deepEqual(written, ['project.tracktionedit']);
	assert.deepEqual(virtual, [{ id: 'voice', path: 'media/00000000000000000000000000000001.wav', size: bytes.length - documentOnly.length }]);
});

test('a forward clip and its reversed sibling share one virtual source', async () => {
	const project = createSoundscaperProject({ sampleRate: 48_000,
		sources: [{ id: 'voice', channelCount: 2, frameCount: 12, sampleRate: 48_000, chunkFrames: 4 }],
		clips: [{ id: 'forward', sourceId: 'voice', durationFrames: 4, sourceStartFrame: 3 },
			{ id: 'backward', sourceId: 'voice', timelineStartFrame: 4, durationFrames: 4, sourceStartFrame: 3, reversed: true }],
		tracks: [{ id: 'track', clipIds: ['forward', 'backward'] }],
	});
	const chunks: Uint8Array[] = [];
	await writeTracktionPlaybackPcm(project, null, async () => async bytes => { chunks.push(bytes); }, undefined, () => true);
	const names: string[] = [];
	await stageTracktionPlaybackPcm(access(Buffer.concat(chunks)), {
		async writeFile(path, write) {
			assert.equal(path, 'project.tracktionedit');
			await write(async body => {
				const clips = Array.from(new TextDecoder().decode(body).matchAll(/<AUDIOCLIP\b[^>]+/gu), match => match[0]);
				assert.equal(clips.length, 2);
				assert.ok(clips[0]!.includes(`source="${names[0]}"`) && clips[1]!.includes(`source="${names[1]}"`));
				assert.match(clips[1]!, /isReversed="0"/u);
				assert.ok(clips[1]!.includes(`offset="${5 / 48_000}"`));
			});
		},
	}, new AbortController().signal, { timelineOnly: true }, {
		sourceIds: new Set(['voice']),
		register(id, path, size, header, reverseFrameBytes) {
			assert.equal(id, 'voice');
			assert.match(path, /^media\/[a-f0-9]{32}\.wav$/u);
			assert.equal(size - header.byteLength, 12 * 8);
			assert.equal(reverseFrameBytes, names.length === 0 ? undefined : 8);
			names.push(path);
		},
	});
	assert.equal(new Set(names).size, 2);
});

test('a one-hour inline MIDI score stages as notes without opening the generated PCM source', async () => {
	const frames = 48_000 * 60 * 60;
	const clip = createMidiClip({ id: 'score', sourceId: 'generated', durationFrames: frames, sourceDurationFrames: frames,
		notes: [{ id: 'held', pitch: 60, channel: 0, velocity: 90, startFrame: 0, durationFrames: frames - 128 }] });
	const project = createSoundscaperProject({ sampleRate: 48_000, clips: [clip],
		tracks: [createMidiTrack({ id: 'keys', instrument: 'triangle', clipIds: [clip.id] })],
		sources: [{ id: 'generated', sampleRate: 48_000, frameCount: frames, chunkFrames: 48_000, channelCount: 1 }],
	});
	const converted = readTracktionEditorEdit(project);
	assert.ok(converted);
	assert.equal(converted.omitMedia('generated'), true);
	const parts: Uint8Array[] = [];
	await writeTracktionPlaybackPcm(project, { readSourceChunks(): never {
		assert.fail('Tracktion owns the score synthesis.');
	} }, async maximum => {
		assert.ok(maximum < 32 * 1024);
		return async part => { parts.push(part); };
	}, undefined, converted.omitMedia);
	const outputs: string[] = [];
	await stageTracktionPlaybackPcm(new Blob(parts.map(part => Uint8Array.from(part))), {
		async writeFile(path, write) {
			outputs.push(path);
			await write(async body => { assert.match(new TextDecoder().decode(body), /<MIDICLIP\b/u); });
		},
	}, new AbortController().signal, { timelineOnly: true });
	assert.deepEqual(outputs, ['project.tracktionedit']);
});

test('Tracktion reads the next source block during an admitted PCM append', async () => {
	const project = createSoundscaperProject({ sampleRate: 48_000,
		sources: [{ id: 'voice', channelCount: 1, frameCount: 2, sampleRate: 48_000, chunkFrames: 1 }],
		clips: [{ id: 'phrase', sourceId: 'voice', durationFrames: 2 }],
		tracks: [{ id: 'track', clipIds: ['phrase'] }],
	});
	const firstAppend = deferred<void>();
	const acknowledge = deferred<void>();
	let nextRead = false;
	let appends = 0;
	const pending = writeTracktionPlaybackPcm(project, { async *readSourceChunks() {
		yield { index: 0, frames: 1, channels: [Float32Array.of(.25)] };
		nextRead = true;
		yield { index: 1, frames: 1, channels: [Float32Array.of(.5)] };
	} }, async () => async () => {
		if (++appends === 4) {
			firstAppend.resolve(undefined);
			await acknowledge.promise;
		}
	});
	void pending.catch(firstAppend.reject);
	try {
		await firstAppend.promise;
		await settle();
		assert.equal(nextRead, true);
	} finally {
		acknowledge.resolve(undefined);
		await pending;
	}
	assert.equal(appends, 5);
});

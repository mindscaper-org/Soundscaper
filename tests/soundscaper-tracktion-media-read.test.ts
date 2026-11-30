/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { createAudioSource } from '../src/common/editor/project-media-factory.ts';
import { createWavHeader } from '../src/common/editor/wav.js';
import { openTracktionMidiPcmSource } from '../src/soundscaper/tracktion-media-read.ts';
import { answerTracktionMediaRead, tracktionMediaReadHeader } from '../src/soundscaper/tracktion-media-wire.ts';
import { tracktionPlaybackWavFormat } from '../src/soundscaper/tracktion-playback-pcm.ts';
import { deferred } from './helpers/async-test-control.ts';

for (const prepared of [false, true]) test(`Tracktion pulls the requested bytes of a long source after preparation ${prepared}`, async () => {
	const source = createAudioSource({ id: 'MIDI', sampleRate: 48_000, channelCount: 2,
		chunkFrames: 1024, frameCount: 48_000 * 3600 });
	const header = createWavHeader(tracktionPlaybackWavFormat(source));
	const requests: Array<{ start: number; origin: number; frames: number }> = [];
	let released = 0;
	const pcm = openTracktionMidiPcmSource(source, async origin => ({
		channelCount: 2,
		async render(start, frames) {
			requests.push({ start, origin, frames });
			return [new Float32Array(frames).fill(.25), new Float32Array(frames).fill(-.5)];
		},
		async close() { released++; },
	}), { prepareFirstBlock: prepared });
	const headerCopy = new Uint8Array(header.byteLength);
	await pcm.read(0, headerCopy);
	assert.deepEqual(headerCopy, Uint8Array.from(header));
	assert.deepEqual(requests, []);
	const lateFrame = 14_282 * 8192;
	const position = header.byteLength + lateFrame * 2 * 4 + 11;
	const target = new Uint8Array(13);
	await pcm.read(position, target);
	const interleaved = new Uint8Array(8);
	const view = new DataView(interleaved.buffer);
	view.setFloat32(0, .25, true);
	view.setFloat32(4, -.5, true);
	assert.deepEqual(target, Uint8Array.from({ length: target.length }, (_, i) => interleaved[(11 + i) % 8]!));
	assert.deepEqual(requests, [{ start: lateFrame, origin: lateFrame, frames: 8192 }]);
	await pcm.read(position + 8192 * 2 * 4, target);
	await pcm.read(position, target);
	assert.deepEqual(requests, [
		{ start: lateFrame, origin: lateFrame, frames: 8192 },
		{ start: lateFrame + 8192, origin: lateFrame, frames: 8192 },
	]);
	await pcm.close();
	assert.equal(released, prepared ? 2 : 1);
	await assert.rejects(pcm.read(position, target), /closed/iu);
});

test('canonical MIDI range reads advance the original synth in bounded work', async () => {
	const source = createAudioSource({ id: 'MIDI', sampleRate: 48_000, frameCount: 200_000, channelCount: 1 });
	const frames: number[] = [];
	let position = 0;
	const pcm = openTracktionMidiPcmSource(source, async origin => {
		assert.equal(origin, 0);
		return { channelCount: 1, async advance(until) { frames.push(until); position = until; }, async render(start, count) {
			assert.equal(start, position);
			position += count;
			return [new Float32Array(count).fill(.5)];
		}, async close() {} };
	}, { sourceMode: 'canonical' });
	try {
		const header = createWavHeader(tracktionPlaybackWavFormat(source));
		let progress = 0;
		const samples = new Uint8Array(4);
		await pcm.read(header.length + 163_840 * 4, samples, undefined, () => { progress++; });
		assert.deepEqual(frames, [65_536, 131_072, 163_840]);
		assert.equal(progress, 3);
		assert.equal(new DataView(samples.buffer).getFloat32(0, true), .5);
	} finally { await pcm.close(); }
});

test('a shared read is completed only through a source owned by its Edit', async () => {
	const source = createAudioSource({ id: 'source', sampleRate: 48_000, frameCount: 1, channelCount: 1 });
	const pcm = openTracktionMidiPcmSource(source, async () => { assert.fail('A WAVE header does not open the source'); });
	const response = new SharedArrayBuffer(tracktionMediaReadHeader + 4);
	const status = new Int32Array(response, 0, 1);
	const sources = new Map([['source', pcm]]);
	const request = { mediaRead: 1, offset: 0, length: 4, response };
	await answerTracktionMediaRead({ ...request, sourceId: 'other' }, sources);
	assert.equal(Atomics.load(status, 0), -1);
	await answerTracktionMediaRead({ ...request, sourceId: 'source' }, sources);
	assert.equal(Atomics.load(status, 0), 1);
	assert.equal(new TextDecoder().decode(new Uint8Array(response, tracktionMediaReadHeader)), 'RIFF');
	await assert.rejects(answerTracktionMediaRead({ ...request, sourceId: 'source', offset: pcm.byteLength }, sources), /outside/u);
	assert.equal(Atomics.load(status, 0), -1);
	await pcm.close();
});

test('source advancement renews the native read without publishing incomplete PCM', async () => {
	const response = new SharedArrayBuffer(tracktionMediaReadHeader + 4);
	const status = new Int32Array(response, 0, 1);
	const finish = deferred<void>();
	const advanced = deferred<void>();
	const source = { byteLength: 4, async close() {}, async read(_offset: number, target: Uint8Array, _signal?: AbortSignal, progress?: () => void) {
		progress?.();
		advanced.resolve(undefined);
		await finish.promise;
		target.set([1, 2, 3, 4]);
	} };
	const read = answerTracktionMediaRead({ mediaRead: 1, sourceId: 'source', offset: 0, length: 4, response }, new Map([['source', source]]));
	await advanced.promise;
	try {
		assert.ok(Atomics.load(status, 0) > 1);
		assert.deepEqual(new Uint8Array(response, tracktionMediaReadHeader), new Uint8Array(4));
	} finally { finish.resolve(undefined); await read; }
	assert.equal(Atomics.load(status, 0), 1);
	assert.deepEqual(new Uint8Array(response, tracktionMediaReadHeader), Uint8Array.of(1, 2, 3, 4));
});

test('closing an Edit during source admission releases the pending instrument', async () => {
	const source = createAudioSource({ id: 'source', sampleRate: 48_000, frameCount: 1, channelCount: 1 });
	const permission = deferred<void>();
	let released = 0;
	const pcm = openTracktionMidiPcmSource(source, async () => {
		await permission.promise;
		return { channelCount: 1, async render() { assert.fail('The Edit has already closed'); }, async close() { released++; } };
	});
	const reading = pcm.read(pcm.byteLength - 4, new Uint8Array(4));
	const closed = pcm.close();
	permission.resolve(undefined);
	await assert.rejects(reading, /closed/u);
	await closed;
	assert.equal(released, 1);
});

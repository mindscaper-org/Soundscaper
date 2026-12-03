/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
	assembleWordsFromTokens,
	createSherpaRecognizerFactory,
	sherpaResultToRecognition,
} from '../desktop/assistance-sherpa-recognizer.ts';
import { ingestRecognitionResult } from '../src/common/editor/assistance/transcript-ingest.ts';
import { writeSherpaVadWave } from './helpers/sherpa-vad-wave.ts';

/**
 * The opening of the shipped test clip as the real model decoded it: sub-word
 * tokens, a timestamp and duration each, and an empty words array.
 */
const MEASURED = Object.freeze({
	text: "Well, I don't wish to see it",
	tokens: [' Well', ',', ' I', ' don', "'", 't', ' w', 'ish', ' to', ' see', ' it'],
	timestamps: [0.4, 0.64, 0.72, 0.88, 1.04, 1.04, 1.04, 1.2, 1.36, 1.52, 1.68],
	durations: [0.24, 0.08, 0.16, 0.16, 0, 0, 0.16, 0.16, 0.16, 0.16, 0.08],
	lang: 'en',
});

test('sub-word tokens are assembled into words on the leading-space boundary', () => {
	const words = assembleWordsFromTokens(MEASURED);

	assert.deepEqual(words.map(({ text }) => text), [
		'Well,', 'I', "don't", 'wish', 'to', 'see', 'it',
	], 'punctuation stays attached to the word it followed');

	const [first] = words;
	assert.equal(first?.startSeconds, 0.4);
	assert.equal(first?.endSeconds, 0.72, 'a word ends at its last token plus that token duration');

	const contraction = words.find(({ text }) => text === "don't");
	assert.equal(contraction?.startSeconds, 0.88, 'the apostrophe does not start a new word');
	assert.equal(contraction?.endSeconds, 1.04);
});

test('a decode with no durations still yields ordered words', () => {
	const words = assembleWordsFromTokens({
		tokens: [' one', ' two'],
		timestamps: [0, 1],
	});

	assert.deepEqual(words.map(({ text, startSeconds, endSeconds }) => [text, startSeconds, endSeconds]), [
		['one', 0, 0],
		['two', 1, 1],
	]);
});

test('a separator-only token does not supply the next spoken word timestamp', () => {
	const words = assembleWordsFromTokens({
		tokens: [' one', ' ', 'two'], timestamps: [0.2, 0.3, 0.8], durations: [0.1, 0, 0.1],
	});
	assert.deepEqual(words.map(({ text, startSeconds }) => [text, startSeconds]), [['one', 0.2], ['two', 0.8]]);
});

test('a repeated timestamp for a final word piece preserves earlier token coverage', () => {
	const [word] = assembleWordsFromTokens({
		tokens: [' sw', 'im'], timestamps: [0.32, 0.32], durations: [0.08, 0],
	});
	assert.equal(word?.endSeconds, 0.4);
});

test('transducer duration rounding cannot extend a word past the next word', () => {
	const timestamps = [0.96, 1.04, 1.12].map(Math.fround);
	const recognizer = sherpaResultToRecognition({
		text: 'One two three', tokens: [' One', ' two', ' three'], timestamps,
		durations: [0.08, 0.12, 0.08].map(Math.fround),
	}, 2);
	const words = recognizer.segments[0]!.words!;
	assert.deepEqual(words.map(({ text }) => text), ['One', 'two', 'three']);
	assert.equal(words[0]!.endSeconds, timestamps[1]);
	assert.equal(words[1]!.endSeconds, timestamps[2]);
	assert.equal(words[2]!.endSeconds, timestamps[2]! + Math.fround(0.08));
});

test('misaligned runtime output is refused rather than zipped together', () => {
	assert.throws(
		() => assembleWordsFromTokens({ tokens: [' a', ' b'], timestamps: [0] }),
		/timestamp per token mismatch/iu,
	);
	assert.throws(
		() => assembleWordsFromTokens({ tokens: [' a'], timestamps: [0], durations: [0.1, 0.2] }),
		/duration per token mismatch/iu,
	);
});

test('an offline decode becomes exactly one segment', () => {
	const recognition = sherpaResultToRecognition(MEASURED, 2.5);

	assert.equal(recognition.language, 'en');
	assert.equal(recognition.segments.length, 1, 'segmenting utterances is voice-activity detection work');
	const [segment] = recognition.segments;
	assert.equal(segment?.startSeconds, 0.4);
	assert.equal(segment?.endSeconds, 2.5, 'the segment covers the submitted range');
	assert.equal(segment?.text, "Well, I don't wish to see it");
	assert.equal(segment?.words?.length, 7);
	assert.equal(segment?.speaker, null);
});

test('an unreported language comes back as null rather than blank', () => {
	// The runtime returns lang: '' for models that identify no language, which
	// the recognition contract refuses as a language value.
	assert.equal(sherpaResultToRecognition({ ...MEASURED, lang: '' }, 2.5).language, null);
	assert.equal(sherpaResultToRecognition({ ...MEASURED, lang: '  ' }, 2.5).language, null);
	assert.equal(sherpaResultToRecognition({ ...MEASURED, lang: 'en' }, 2.5).language, 'en');
	assert.equal(sherpaResultToRecognition({ text: '', tokens: [], timestamps: [], lang: '' }, 1).language, null);
});

test('a decode that recognized nothing produces no segments', () => {
	assert.deepEqual(sherpaResultToRecognition({ text: '', tokens: [], timestamps: [] }, 5).segments, []);
});

test('the decoded result conforms onto the project sample grid', () => {
	const recognition = sherpaResultToRecognition(MEASURED, 2.5);
	const { transcript, conformedBoundaries } = ingestRecognitionResult(recognition, {
		sourceId: 'source-1', sampleRate: 48_000, modelId: 'parakeet-tdt-0.6b-v2',
	});

	assert.equal(conformedBoundaries, 0, 'the measured decode needs no conforming');
	assert.deepEqual(
		transcript.segments[0]?.words.slice(0, 3).map(({ text, startFrame, endFrame }) => (
			[text, startFrame, endFrame]
		)),
		[
			['Well,', 19_200, 34_560],
			['I', 34_560, 42_240],
			["don't", 42_240, 49_920],
		],
		'0.4 s lands on sample 19200 and 0.88 s on 42240 at 48 kHz',
	);
});

test('a runtime without an offline recognizer is refused', () => {
	assert.throws(() => createSherpaRecognizerFactory({}), /does not expose an offline recognizer/iu);
	assert.throws(() => createSherpaRecognizerFactory(null), /does not expose an offline recognizer/iu);
	assert.throws(
		() => createSherpaRecognizerFactory({ default: { OfflineRecognizer: 1 } }),
		/does not expose an offline recognizer/iu,
	);
});

test('a CommonJS namespace is unwrapped to the module it carries', () => {
	// A dynamic import of this package yields a namespace whose interop default
	// holds the API, so both shapes have to resolve to the same factory.
	const module = {
		OfflineRecognizer: class {
			createStream() { return { acceptWaveform: () => undefined }; }

			decode() { /* no decoding needed for the shape check */ }

			getResult() { return MEASURED; }
		},
		readWave: () => ({ samples: new Float32Array(16_000), sampleRate: 16_000 }),
	};

	assert.doesNotThrow(() => createSherpaRecognizerFactory(module));
	assert.doesNotThrow(() => createSherpaRecognizerFactory({ default: module }));
});

test('the factory drives the runtime and returns a conformable result', async () => {
	const calls: string[] = [];
	const runtime = {
		OfflineRecognizer: class {
			createStream() {
				calls.push('createStream');
				return { acceptWaveform: () => calls.push('acceptWaveform') };
			}

			decode() { calls.push('decode'); }

			getResult() { return MEASURED; }
		},
		readWave: (path: string, enableExternalBuffer = true) => {
			assert.equal(enableExternalBuffer, false, 'Electron requires V8-owned audio buffers');
			calls.push(`readWave:${path}`);
			return { samples: new Float32Array(40_000), sampleRate: 16_000 };
		},
	};

	const recognizer = await createSherpaRecognizerFactory(runtime).create({
		audioPath: '/media/episode.wav',
		model: { encoder: '/e', decoder: '/d', joiner: '/j', tokens: '/t' },
	});
	const result = await recognizer.recognize('/media/episode.wav');

	assert.deepEqual(calls, [
		'readWave:/media/episode.wav', 'createStream', 'acceptWaveform', 'decode',
	]);
	assert.equal(result.segments[0]?.endSeconds, 2.5, 'the segment spans the 40000-sample clip');
});

test('the factory decodes only reviewed VAD ranges and restores absolute word timing', async (t) => {
	const root = await mkdtemp(join(tmpdir(), 'sherpa-vad-recognition-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	const vadPath = join(root, 'voice-activity.json');
	const pcm = Float32Array.from({ length: 160_000 }, (_, index) => (index % 49 - 24) / 32);
	const { audioPath } = await writeSherpaVadWave(t, pcm);
	await writeFile(vadPath, JSON.stringify({ sampleRate: 16_000, segments: [
		{ startSample: 16_000, sampleCount: 80_000 },
		{ startSample: 112_000, sampleCount: 12_800 },
	] }));
	const accepted: Float32Array[] = [];
	let decoded = -1;
	const results = [
		{ text: ' first', tokens: [' first'], timestamps: [0.25], durations: [0.25], lang: 'en' },
		{ text: ' second', tokens: [' second'], timestamps: [Math.fround(0.72)], durations: [Math.fround(0.08)], lang: 'en' },
	];
	const runtime = {
		OfflineRecognizer: class {
			createStream() {
				return { acceptWaveform: ({ samples }: { samples: Float32Array }) => {
					accepted.push(samples);
				} };
			}

			decode() { decoded += 1; }

			getResult() { return results[decoded]!; }
		},
		readWave() { assert.fail('Reviewed speech must use only the selected PCM ranges.'); },
	};
	const progress: Array<readonly [number, number]> = [];
	const recognizer = await createSherpaRecognizerFactory(runtime).create({
		audioPath, voiceActivityPath: vadPath,
		model: { encoder: '/e', decoder: '/d', joiner: '/j', tokens: '/t' },
		onProgress: ({ completed, total }) => progress.push([completed, total]),
	});
	const result = await recognizer.recognize(audioPath, vadPath);

	assert.deepEqual(accepted, [pcm.subarray(16_000, 96_000), pcm.subarray(112_000, 124_800)]);
	assert.deepEqual(result.segments.map(({ startSeconds, endSeconds, words }) => ({
		startSeconds, endSeconds, word: words?.[0],
	})), [
		{ startSeconds: 1.25, endSeconds: 6,
			word: { text: 'first', startSeconds: 1.25, endSeconds: 1.5, confidence: null } },
		{ startSeconds: 7 + Math.fround(0.72), endSeconds: 7.8,
			word: { text: 'second', startSeconds: 7 + Math.fround(0.72), endSeconds: 7.8, confidence: null } },
	]);
	assert.deepEqual(progress, [[1, 2], [2, 2]]);
});

test('zero, malformed, and out-of-range VAD never fall back to whole-audio recognition', async (t) => {
	const root = await mkdtemp(join(tmpdir(), 'sherpa-vad-refusal-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	const vadPath = join(root, 'voice-activity.json');
	const { audioPath } = await writeSherpaVadWave(t, new Float32Array(32_000));
	let decodes = 0;
	const runtime = {
		OfflineRecognizer: class {
			createStream() { throw new Error('must not create a stream'); }
			decode() { decodes += 1; }
			getResult() { return MEASURED; }
		},
		readWave() { assert.fail('An empty or invalid activity result must not load the whole WAV.'); },
	};
	const recognizer = await createSherpaRecognizerFactory(runtime).create({
		audioPath, voiceActivityPath: vadPath,
		model: { encoder: '/e', decoder: '/d', joiner: '/j', tokens: '/t' },
	});
	await writeFile(vadPath, '{"sampleRate":16000,"segments":[]}');
	assert.deepEqual(await recognizer.recognize(audioPath, vadPath), {
		language: null, segments: [],
	});
	await writeFile(vadPath, '{not-json');
	await assert.rejects(recognizer.recognize(audioPath, vadPath), /malformed.*JSON/iu);
	await writeFile(vadPath, JSON.stringify({ sampleRate: 16_000,
		segments: [{ startSample: 31_000, sampleCount: 2_000 }] }));
	await assert.rejects(recognizer.recognize(audioPath, vadPath), /exceeds.*audio/iu);
	assert.equal(decodes, 0);
});

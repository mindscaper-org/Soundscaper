/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import manifest from '../config/local-model-real-test-cases.json' with { type: 'json' };
import {
	localAssistanceCaseRunsInProduct,
} from './electron/local-assistance-models/product-case-policy.js';
import { modelOutputReservations } from './electron/local-assistance-models/model-operation.js';

const SOUNDSCAPER_CASES = Object.freeze([
	'basic-pitch-melody-chords',
	'beat-this-final-beats',
	'beat-this-small-beats',
	'deepfilter-enhancement',
	'dereverb-room-speech',
	'dpdfnet2-48khz-speech-enhancement',
	'gtcrn-speech-enhancement',
	'kokoro-speech-generation',
	'nomic-text-embedding',
	'panns-audio-tags',
	'parakeet-v2-transcript',
	'parakeet-v3-transcript',
	'qwen-editorial-proposals',
	'silero-voice-activity',
	'speaker-diarization',
	'tiger-dialogue-music-effects',
	'voicefixer-speech-declipping',
	'voxlock-speech-enhancement',
	'wav2vec2-word-alignment',
	'whisper-turbo-transcript',
]);

test('real-model product policy covers each product’s available operations', () => {
	const cases = manifest.cases ?? manifest;
	assert.deepEqual(cases.filter((modelCase) => localAssistanceCaseRunsInProduct(
		'framescaper', modelCase.operation,
	)).map(({ id }) => id).sort(), cases.filter(({ operation }) => operation !== 'music-transcription').map(({ id }) => id).sort());
	assert.deepEqual(cases.filter((modelCase) => localAssistanceCaseRunsInProduct(
		'soundscaper', modelCase.operation,
	)).map(({ id }) => id).sort(), SOUNDSCAPER_CASES);
	assert.throws(() => localAssistanceCaseRunsInProduct('launcher', 'speech-recognition'), /product/iu);
	assert.equal(localAssistanceCaseRunsInProduct('soundscaper', 'optical-character-recognition'), false);
});

test('Basic Pitch reserves the authored MIDI note output in the packaged model test', () => {
	assert.deepEqual(modelOutputReservations('music-transcription'), [{ role: 'midi-notes',
		mediaType: 'application/vnd.soundscaper.midi-notes+json', maximumByteLength: 32 * 1024 * 1024 }]);
});

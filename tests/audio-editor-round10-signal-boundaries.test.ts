/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { generateAudioEditorSignal } from '../src/common/editor/generators.js';
import { encodeMorseCode, morseCodeKeying, morseCodeUnitCount, summarizeMorseCode } from '../src/common/editor/morse-code.ts';
import { generatorDtmfDurations } from '../src/common/editor/ui/dialogs/GeneratorDialog.jsx';
import { createAudioGeneratorService } from '../src/common/editor/controller/edit/generator-service.ts';
import { createFixture, project } from './helpers/audio-editor-generator-service-fixture.ts';

test('DTMF admits an exact fifteen-slot tone strip at 44.1 kHz', () => {
	const sampleRate = 44_100;
	const sequence = '1234567890ABCD#';
	const timing = generatorDtmfDurations(sequence.length / sampleRate, 100, sequence.length);
	const result = generateAudioEditorSignal('dtmf', {
		sampleRate, sequence, durationSeconds: timing.totalSeconds,
		toneSeconds: timing.toneSeconds, silenceSeconds: timing.silenceSeconds,
	});
	assert.equal(result.frameCount, 15);
	assert.ok(result.channels[0].every(sample => Math.abs(sample) > 0.001));
	assert.throws(() => generateAudioEditorSignal('dtmf', {
		sampleRate, sequence, durationSeconds: 14 / sampleRate,
		toneSeconds: 14 / sampleRate / sequence.length, silenceSeconds: 0,
	}), /toneSeconds/u);
});

test('quarter-rate sawtooth tones remain bipolar and have zero mean over every cycle', () => {
	const result = generateAudioEditorSignal('tone', {
		sampleRate: 48_000, frequency: 12_000, waveform: 'sawtooth', amplitude: 0.8, durationSeconds: 0.01,
	});
	const samples = result.channels[0];
	for (let start = 0; start < samples.length; start += 4) {
		const cycle = samples.slice(start, start + 4);
		assert.ok(cycle.some(sample => sample < 0));
		assert.ok(cycle.some(sample => sample > 0));
		assert.ok(Math.abs(cycle.reduce((sum, sample) => sum + sample, 0)) < 1e-6);
	}
});

test('Morse distinguishes supported lower-case letters from unsupported Unicode expansions', () => {
	assert.deepEqual(encodeMorseCode('sos'), encodeMorseCode('SOS'));
	assert.deepEqual(summarizeMorseCode('ß ı Ж', 20).unsupported, ['ß', 'ı', 'Ж']);
	assert.throws(() => encodeMorseCode('ß'), /unsupported character: ß/u);
});

test('Morse duration totals equal actual keying including character and word gaps', () => {
	for (const text of ['SOS', '@,?', 'A B\nC', 'PARIS PARIS', ' A  B  C ']) {
		const words = encodeMorseCode(text);
		assert.equal(morseCodeUnitCount(words), morseCodeKeying(words).reduce((total, entry) => total + entry.units, 0));
	}
});

test('generator leaves unselected audio between separately selected clips untouched', async () => {
	const base = project();
	const clips = [0, 100, 200].map((timelineStartFrame, index) => ({
		...base.clips[0]!, id: 'clip-' + index, timelineStartFrame,
	}));
	const selected = { ...base, clips, tracks: [{ ...base.tracks[0]!, clipIds: clips.map(clip => clip.id) }],
		selection: { startFrame: 0, endFrame: 0, trackIds: ['track-a'], clipIds: ['clip-0', 'clip-2'] } };
	const fixture = createFixture({ getProject: () => selected,
		generateChannels: async () => { throw new Error('Generation reached DSP'); } });
	await assert.rejects(createAudioGeneratorService(fixture.dependencies).generateSignal('tone'), /continuous time range/u);
	assert.deepEqual(fixture.commits, []);
});

test('generator rejects a spectral edit and cursor insertion on a locked track before DSP', async () => {
	const base = project();
	const frequencyLimited = { ...base, selection: { ...base.selection!, frequencyRange: { minimumFrequency: 100, maximumFrequency: 200 } } };
	const locked = { ...base, selection: { startFrame: 0, endFrame: 0, trackIds: ['track-a'] }, clips: [],
		tracks: [{ ...base.tracks[0]!, clipIds: [], locked: true }] };
	for (const [selection, message] of [[frequencyLimited, /frequency selection/u], [locked, /unlock/iu]] as const) {
		const fixture = createFixture({ getProject: () => selection,
			generateChannels: async () => { throw new Error('Generation reached DSP'); } });
		await assert.rejects(createAudioGeneratorService(fixture.dependencies).generateSignal('tone'), message);
		assert.deepEqual(fixture.commits, []);
	}
});

test('cursor insertion captures the same snap target before asynchronous generation', async () => {
	const base = project('project-a', { startFrame: 20, endFrame: 20, trackIds: ['track-a'] });
	let position = 140;
	const fixture = createFixture({
		getProject: () => base, getPositionFrames: () => position, snapFrame: value => Math.round(Number(value) / 100) * 100,
		generateChannels: async () => {
			position = 840;
			return { frameCount: 10, channelCount: 1, channels: [new Float32Array(10)] };
		},
	});
	await createAudioGeneratorService(fixture.dependencies).generateSignal('tone');
	const [result] = fixture.commits;
	assert.ok(result?.command.type === 'batch');
	const clip = result.command.commands.find(command => command.type === 'clip/add');
	assert.equal(clip?.clip.timelineStartFrame, 100);
});

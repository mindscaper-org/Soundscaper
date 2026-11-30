/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { unzipSync } from 'fflate';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { TracktionProjectService } from '../../../desktop/tracktion-project-service.ts';
import { createMidiClip, createMidiTrack } from '../../../src/common/editor/midi-factory.ts';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';
import { buildLegacyTracktionEdit } from '../../../src/soundscaper/tracktion-legacy-edit.ts';
import { assertTone, legacyMidiArchive } from './midi_fixture.ts';
import { waveData } from './wave_fixture.ts';

import './midi_audition_peer_test.ts';

test('the built-in MIDI instrument renders identical PCM on repeated export', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const sampleRate = 48_000, durationFrames = 12_000;
	const clip = createMidiClip({ id: 'clip', sourceId: 'source', durationFrames,
		notes: [{ id: 'note', pitch: 69, startFrame: 0, durationFrames, channel: 0, velocity: 100 }] });
	const project = createSoundscaperProject({ sampleRate, clips: [clip],
		sources: [{ id: 'source', sampleRate, frameCount: durationFrames, channelCount: 1 }],
		tracks: [createMidiTrack({ id: 'keys', instrument: 'sine', clipIds: [clip.id] })] });
	const { edit } = buildLegacyTracktionEdit(project, { timelineOnly: true });
	const root = await mkdtemp(join(tmpdir(), 'tracktion-midi-phase-'));
	const projectDirectory = join(root, 'edit'), exchangeDirectory = join(root, 'exchange');
	const output = join(exchangeDirectory, 'output');
	try {
		await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
		await writeFile(join(projectDirectory, 'project.tracktionedit'), edit);
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), mode: 'open' });
		try {
			const render = async (key: string) => {
				const asset = key.repeat(16);
				await peer.request({ kind: 'renderPcm', revision: 0, start: 0, end: durationFrames, asset });
				return waveData(await readFile(join(output, asset + '.wav')));
			};
			const first = await render('91');
			const second = await render('92');
			assert.equal(first.length, durationFrames * 8);
			assert.ok(first.some(byte => byte !== 0), 'the exported MIDI note is audible');
			assert.ok(first.equals(second), 'unchanged MIDI must export identical Float32 samples');
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

for (const withGain of [false, true]) test(
	`a MIDI fade ${withGain ? 'and gain envelope leave' : 'leaves'} an overlapping oscillator audible through the shared track delay`, async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const rate = 48_000, length = 24_000, delay = 6_000;
	const clip = (id: string, pitch: number, start: number, frames: number, fadeInFrames = 0, fadeOutFrames = 0) => createMidiClip({
		id, sourceId: 'source', timelineStartFrame: start, durationFrames: frames,
		sourceDurationFrames: frames, fadeInFrames, fadeInShape: 2, fadeOutFrames, fadeOutShape: 2,
		notes: [{ id: 'note', pitch, startFrame: 0, durationFrames: frames, channel: 0, velocity: 100 }],
	});
	const faded = clip('faded', 69, 0, length, 14_400, 4_800);
	const controlled = { ...faded, gain: .5, envelope: [{ frame: 0, value: .5 }, { frame: 9_600, value: .5 },
		{ frame: 14_400, value: 1 }] };
	const muted = { ...clip('muted', 57, 2_400, 19_200), gain: 0 };
	const clips = [withGain ? controlled : faded, clip('retained', 81, 2_400, 19_200), ...(withGain ? [muted] : [])];
	const project = createSoundscaperProject({ sampleRate: rate, clips,
		sources: [{ id: 'source', sampleRate: rate, frameCount: length, channelCount: 2 }],
		tracks: [createMidiTrack({ id: 'keys', instrument: 'sine', clipIds: clips.map(({ id }) => id),
			effects: [{ id: 'delay', type: 'delay', enabled: true, params: { time: delay / rate, feedback: 0, mix: 1 } }] })],
	});
	const { edit } = buildLegacyTracktionEdit(project, { timelineOnly: true });
	const root = await mkdtemp(join(tmpdir(), 'tracktion-midi-fades-'));
	const projectDirectory = join(root, 'edit');
	const exchangeDirectory = join(root, 'exchange');
	const output = join(exchangeDirectory, 'output');
	try {
		await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
		await writeFile(join(projectDirectory, 'project.tracktionedit'), edit);
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), mode: 'open' });
		try {
			const asset = '41'.repeat(16);
			await peer.request({ kind: 'renderPcm', revision: 0, start: 0, end: length + delay, asset });
			const pcm = waveData(await readFile(join(output, asset + '.wav')));
			assert.equal(pcm.length, (length + delay) * 8);
			assert.ok(pcm.subarray(0, delay * 8).every(byte => byte === 0), 'only the delay return is audible');
			const magnitude = (data: Buffer, offset: number, pitch: number, frames = 1_200) => {
				let real = 0, imaginary = 0;
				for (let index = 0; index < frames; index++) {
					const sample = data.readFloatLE((delay + offset + index) * 8);
					const phase = 2 * Math.PI * pitch * index / rate;
					real += sample * Math.cos(phase);
					imaginary += sample * Math.sin(phase);
				}
				return 2 * Math.hypot(real, imaginary) / frames;
			};
			const early = magnitude(pcm, 4_200, 440), full = magnitude(pcm, 16_200, 440);
			const earlyOverlap = magnitude(pcm, 4_200, 880), laterOverlap = magnitude(pcm, 16_200, 880);
			assert.ok(full > .03 && laterOverlap > .03, 'both native oscillators reach the delay');
			const earlyRatio = early / full;
			assert.ok(Math.abs(earlyRatio - (withGain ? .125 : .25)) < .018, `unexpected delayed attack ratio ${earlyRatio}`);
			if (withGain) {
				assert.ok(Math.abs(full / laterOverlap - .5) < .02, 'clip gain is applied after the oscillator');
				const mutedMagnitude = magnitude(pcm, 16_200, 220, 2_400);
				assert.ok(mutedMagnitude < .001, `the muted clip contributed a ${mutedMagnitude} tone`);
			}
			const endRatio = magnitude(pcm, 22_200, 440) / full;
			assert.ok(Math.abs(endRatio - Math.sin(Math.PI / 8) ** 2) < .018, `unexpected delayed fade-out ratio ${endRatio}`);
			assert.ok(Math.abs(earlyOverlap / laterOverlap - 1) < .02, 'the fade does not change the other clip');
			const crop = '42'.repeat(16), start = 4_200, inputEnd = 18_000, end = length + delay;
			await peer.request({ kind: 'renderPcm', revision: 0, start, end, asset: crop, clipInput: { end: inputEnd, isolateStart: true } });
			const cropped = waveData(await readFile(join(output, crop + '.wav')));
			assert.equal(cropped.length, (end - start) * 8);
			assert.ok(cropped.subarray(0, delay * 8).every(byte => byte === 0), 'isolated selection starts with an empty delay');
			assert.ok(cropped.subarray((delay + 1_200) * 8, (delay + 6_000) * 8).some(byte => byte !== 0), 'the cropped MIDI is audible');
			assert.ok(cropped.subarray((inputEnd + delay - start) * 8).every(byte => byte === 0), 'the synth is gated at the cropped clip edge');

			await peer.request({ kind: 'deleteRange', revision: 0, mode: 'allTracks', trackId: null, start: 6_000, end: 8_400 });
			const cut = '43'.repeat(16);
			await peer.request({ kind: 'renderPcm', revision: 1, start: 0, end: end - 2_400, asset: cut });
			const joined = waveData(await readFile(join(output, cut + '.wav')));
			const splitRatio = magnitude(joined, 9_000, 440) / magnitude(pcm, 11_400, 440);
			assert.ok(Math.abs(splitRatio - 1) < .02, `unexpected right split fade ratio ${splitRatio}`);
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('Tracktion plays pedal-held key releases across a cold crop and stops the affected channel at panic', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const sampleRate = 48_000, durationFrames = 36_000, panicFrame = 22_117;
	const clip = createMidiClip({ id: 'clip', sourceId: 'source', durationFrames,
		notes: [
			{ id: 'captured', pitch: 69, startFrame: 0, durationFrames: 10_000, channel: 0, velocity: 100 },
			{ id: 'sustained', pitch: 69, startFrame: 16_000, durationFrames: 20_000, channel: 0, velocity: 100 },
			{ id: 'after-panic', pitch: 69, startFrame: 28_000, durationFrames: 8_000, channel: 0, velocity: 100 },
			{ id: 'other-channel', pitch: 81, startFrame: 0, durationFrames, channel: 15, velocity: 100 },
		],
		interchange: { tempos: [], signatures: [], events: [
			{ frame: 0, status: 0xb0, data: [10, 0] },
			{ frame: 0, status: 0xbf, data: [10, 127] },
			{ frame: 4_000, status: 0xb0, data: [66, 127] },
			{ frame: 6_000, status: 0xb0, data: [124, 0], releaseId: 'omni-off' },
			{ frame: 12_000, status: 0xb0, data: [66, 0] },
			{ frame: 15_840, status: 0xb0, data: [64, 127] },
			{ frame: 19_200, status: 0xb0, data: [123, 0], releaseId: 'all-notes-off' },
			{ frame: panicFrame, status: 0xb0, data: [120, 0] },
			{ frame: 26_000, status: 0xb0, data: [64, 0] },
		] },
	});
	const project = createSoundscaperProject({ sampleRate, clips: [clip],
		sources: [{ id: 'source', sampleRate, frameCount: durationFrames, channelCount: 2 }],
		tracks: [createMidiTrack({ id: 'keys', instrument: 'sine', clipIds: [clip.id] })],
	});
	const { edit } = buildLegacyTracktionEdit(project, { timelineOnly: true });
	const root = await mkdtemp(join(tmpdir(), 'tracktion-midi-release-'));
	const projectDirectory = join(root, 'edit'), exchangeDirectory = join(root, 'exchange');
	const output = join(exchangeDirectory, 'output');
	try {
		await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
		await writeFile(join(projectDirectory, 'project.tracktionedit'), edit);
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), mode: 'open' });
		try {
			async function render(asset: string, start: number, end: number) {
				await peer.request({ kind: 'renderPcm', revision: 0, start, end, asset,
					...(start > 0 && { clipInput: { end, isolateStart: true } }) });
				return waveData(await readFile(join(output, asset + '.wav')));
			}
			const pcm = await render('61'.repeat(16), 0, durationFrames);
			const tone = (data: Buffer, from: number, frequency = 440, channel: 0 | 1 = 0) =>
				stereoToneMagnitude(data, from, frequency, channel, sampleRate);
			assert.ok(tone(pcm, 8_400) > .06, 'sostenuto holds the released key');
			assert.ok(tone(pcm, 13_000) < .001, 'pedal-up ends the captured note');
			assert.ok(tone(pcm, 19_400) > .06, 'All Notes Off leaves the sustained note sounding');
			for (let frame = panicFrame; frame < 28_000; ++frame)
				assert.ok(pcm.readFloatLE(frame * 8) === 0, `All Sound Off must silence the left channel at frame ${frame}`);
			assert.ok(tone(pcm, 23_000, 880, 1) > .06, 'panic stays on its own MIDI channel');
			assert.ok(tone(pcm, 30_000) > .06, 'the next key sounds after panic');

			const cropped = await render('62'.repeat(16), 7_200, 15_600);
			assert.ok(tone(cropped, 600) > .06, 'cold crop restarts the already released sostenuto note');
			assert.ok(tone(cropped, 5_800) < .001, 'the reconstructed note honors its source pedal-up time');
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('Tracktion switches the active Mono key at its source frame and restores Poly chords', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const sampleRate = 48_000, durationFrames = 72_000, handoff = 10_003;
	const note = (id: string, pitch: number, startFrame: number, end: number, channel = 0) => ({
		id, pitch, startFrame, durationFrames: end - startFrame, channel, velocity: 100,
	});
	const clip = createMidiClip({ id: 'clip', sourceId: 'source', durationFrames, notes: [
		note('held', 57, 0, 30_000), note('latest', 69, handoff, 20_000),
		note('poly-low', 57, 34_000, 47_000), note('poly-high', 69, 37_000, 47_000),
		note('first-press', 57, 49_000, 70_000), { ...note('repeated-press', 57, 54_000, 60_000), velocity: 40 },
		note('isolated', 81, 0, durationFrames, 15),
	], interchange: { tempos: [], signatures: [], events: [
		{ frame: 0, status: 0xb0, data: [10, 0] },
		{ frame: 0, status: 0xbf, data: [10, 127] },
		{ frame: 0, status: 0xb0, data: [126, 1], releaseId: 'mono' },
		{ frame: 34_000, status: 0xb0, data: [127, 0], releaseId: 'poly' },
		{ frame: 48_000, status: 0xb0, data: [126, 1], releaseId: 'mono-again' },
	] } });
	const project = createSoundscaperProject({ sampleRate, clips: [clip],
		sources: [{ id: 'source', sampleRate, frameCount: durationFrames, channelCount: 2 }],
		tracks: [createMidiTrack({ id: 'keys', instrument: 'sine', clipIds: [clip.id] })],
	});
	const { edit } = buildLegacyTracktionEdit(project, { timelineOnly: true });
	const root = await mkdtemp(join(tmpdir(), 'tracktion-midi-mono-'));
	const projectDirectory = join(root, 'edit'), exchangeDirectory = join(root, 'exchange');
	const output = join(exchangeDirectory, 'output');
	try {
		await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
		await writeFile(join(projectDirectory, 'project.tracktionedit'), edit);
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), mode: 'open' });
		try {
			const asset = '63'.repeat(16);
			await peer.request({ kind: 'renderPcm', revision: 0, start: 0, end: durationFrames, asset });
			const pcm = waveData(await readFile(join(output, asset + '.wav')));
			for (const [frame, low, high] of [[2_400, true, false], [12_000, false, true], [22_000, true, false], [40_800, true, true]] as const) {
				const lowTone = stereoToneMagnitude(pcm, frame, 220, 0, sampleRate);
				const highTone = stereoToneMagnitude(pcm, frame, 440, 0, sampleRate);
				assert.ok(low ? lowTone > .06 : lowTone < .001, `unexpected A3 amplitude ${lowTone} at ${frame}`);
				assert.ok(high ? highTone > .06 : highTone < .001, `unexpected A4 amplitude ${highTone} at ${frame}`);
				assert.ok(stereoToneMagnitude(pcm, frame, 880, 1, sampleRate) > .06, 'Mono leaves the other channel sounding');
			}
			const sample = (frame: number) => Math.abs(pcm.readFloatLE(frame * 8));
			const handoffSamples = Array.from({ length: 8 }, (_, index) => sample(handoff - 7 + index));
			assert.ok(sample(handoff - 1) > .005, `the previous key is sounding just before the handoff: ${handoffSamples.join(', ')}`);
			assert.ok(sample(handoff) < .004, 'its release tail ends at the handoff sample');
			const firstPress = stereoToneMagnitude(pcm, 50_000, 220, 0, sampleRate);
			const repeatedPress = stereoToneMagnitude(pcm, 55_000, 220, 0, sampleRate);
			const resumedPress = stereoToneMagnitude(pcm, 62_000, 220, 0, sampleRate);
			assert.ok(firstPress > .06 && repeatedPress > .008 && repeatedPress < firstPress * .75,
				`a repeated pitch replaces the old key with its own attack velocity: ${firstPress}, ${repeatedPress}`);
			assert.ok(Math.abs(firstPress - resumedPress) < .001, 'releasing the repeat resumes the original key');
			const crop = '64'.repeat(16), start = 21_000, end = 26_000;
			await peer.request({ kind: 'renderPcm', revision: 0, start, end, asset: crop, clipInput: { end, isolateStart: true } });
			const cropped = waveData(await readFile(join(output, crop + '.wav')));
			assert.ok(stereoToneMagnitude(cropped, 600, 220, 0, sampleRate) > .06, 'cold crop finds the resumed key');
			assert.ok(stereoToneMagnitude(cropped, 600, 440, 0, sampleRate) < .001);
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('Tracktion follows MIDI pitch-bend sensitivity changes on held notes and cold crops', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const sampleRate = 48_000, durationFrames = 72_000;
	const clip = createMidiClip({ id: 'clip', sourceId: 'source', durationFrames, notes: [
		{ id: 'bent', pitch: 69, startFrame: 0, durationFrames, channel: 0, velocity: 100 },
		{ id: 'unbent', pitch: 69, startFrame: 0, durationFrames, channel: 1, velocity: 100 },
	], interchange: { tempos: [], signatures: [], events: [
		{ frame: 0, status: 0xb0, data: [10, 0] },
		{ frame: 0, status: 0xb1, data: [10, 127] },
		{ frame: 0, status: 0xb0, data: [101, 0] },
		{ frame: 0, status: 0xb0, data: [100, 0] },
		{ frame: 0, status: 0xb0, data: [6, 12] },
		{ frame: 4_803, status: 0xe0, data: [127, 127] },
		{ frame: 14_411, status: 0xb0, data: [6, 7] },
		{ frame: 14_411, status: 0xb0, data: [38, 50] },
		{ frame: 24_005, status: 0xb0, data: [99, 1] },
		{ frame: 24_005, status: 0xb0, data: [6, 0] },
		{ frame: 33_603, status: 0xb0, data: [121, 0] },
		{ frame: 43_209, status: 0xe0, data: [0, 0] },
		{ frame: 53_001, status: 0xb0, data: [101, 0] },
		{ frame: 53_001, status: 0xb0, data: [100, 0] },
		{ frame: 53_001, status: 0xb0, data: [6, 127] },
		{ frame: 53_001, status: 0xe0, data: [127, 127] },
		{ frame: 63_005, status: 0xe0, data: [0, 64] },
	] } });
	const project = createSoundscaperProject({ sampleRate, clips: [clip],
		sources: [{ id: 'source', sampleRate, frameCount: durationFrames, channelCount: 2 }],
		tracks: [createMidiTrack({ id: 'keys', instrument: 'sine', clipIds: [clip.id] })],
	});
	const { edit } = buildLegacyTracktionEdit(project, { timelineOnly: true });
	const root = await mkdtemp(join(tmpdir(), 'tracktion-midi-bend-'));
	const projectDirectory = join(root, 'edit'), exchangeDirectory = join(root, 'exchange');
	const output = join(exchangeDirectory, 'output');
	try {
		await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
		await writeFile(join(projectDirectory, 'project.tracktionedit'), edit);
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), mode: 'open' });
		try {
			async function render(asset: string, start: number, end: number) {
				await peer.request({ kind: 'renderPcm', revision: 0, start, end, asset, ...(start > 0 && { clipInput: { end, isolateStart: true } }) });
				return waveData(await readFile(join(output, asset + '.wav')));
			}
			const pcm = await render('65'.repeat(16), 0, durationFrames);
			const expectedPitch = (data: Buffer, frame: number, semitones: number, channel: 0 | 1 = 0) => {
				const hz = 440 * 2 ** (semitones / 12);
				const matched = stereoToneMagnitude(data, frame, hz, channel, sampleRate);
				assert.ok(matched > .06, `Expected ${hz} Hz at frame ${frame}, measured amplitude ${matched}`);
			};
			for (const [frame, semitones] of [[1_200, 0], [7_200, 12 * 8191 / 8192], [17_000, 7.5 * 8191 / 8192],
				[27_000, 7.5 * 8191 / 8192], [37_000, 0], [47_000, -7.5], [66_000, 0]] as const) {
				expectedPitch(pcm, frame, semitones);
				expectedPitch(pcm, frame, 0, 1);
			}
			assert.ok(Math.abs(pcm.readFloatLE(53_000 * 8)) > 0.001, 'the note sounds through the sample before the bend');
			for (let frame = 53_001; frame < 63_005; ++frame)
				assert.equal(pcm.readFloatLE(frame * 8), 0, `the bend must silence the oscillator above Nyquist at ${frame}`);
			expectedPitch(pcm, 55_000, 0, 1);
			const cropped = await render('66'.repeat(16), 16_000, 30_000);
			expectedPitch(cropped, 1_200, 7.5 * 8191 / 8192);
			expectedPitch(cropped, 11_000, 7.5 * 8191 / 8192);
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('Tracktion applies MIDI channel pan, volume and expression on the source clock', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const sampleRate = 48_000, timelineStartFrame = 3_600, sourceStartFrame = 6_000, durationFrames = 24_000;
	const clip = createMidiClip({ id: 'clip', sourceId: 'source', timelineStartFrame, sourceStartFrame, durationFrames,
		notes: [
			{ id: 'a', pitch: 69, startFrame: 0, durationFrames: 30_000, channel: 0, velocity: 100 },
			{ id: 'b', pitch: 81, startFrame: 0, durationFrames: 30_000, channel: 15, velocity: 100 },
		],
		interchange: { tempos: [{ frame: 0, bpm: 120 }], signatures: [], events: [
			{ frame: 1_200, status: 0xb0, data: [10, 127] },
			{ frame: 2_400, status: 0xbf, data: [10, 127] },
			{ frame: 12_000, status: 0xb0, data: [7, 64] },
			{ frame: 18_000, status: 0xb0, data: [10, 64] },
			{ frame: 18_000, status: 0xb0, data: [10, 0] },
			{ frame: 20_400, status: 0xb0, data: [11, 32] },
			{ frame: 24_000, status: 0xb0, data: [121, 0] },
		] },
	});
	const project = createSoundscaperProject({ sampleRate, clips: [clip],
		sources: [{ id: 'source', sampleRate, frameCount: 30_000, channelCount: 2 }],
		tracks: [createMidiTrack({ id: 'keys', instrument: 'sine', clipIds: [clip.id] })],
	});
	const { edit } = buildLegacyTracktionEdit(project, { timelineOnly: true });
	const root = await mkdtemp(join(tmpdir(), 'tracktion-midi-channel-mix-'));
	const projectDirectory = join(root, 'edit'), exchangeDirectory = join(root, 'exchange');
	const output = join(exchangeDirectory, 'output');
	try {
		await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
		await writeFile(join(projectDirectory, 'project.tracktionedit'), edit);
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), mode: 'open' });
		try {
			async function render(asset: string, start: number, end: number) {
				await peer.request({ kind: 'renderPcm', revision: 0, start, end, asset,
					...(start > 0 && { clipInput: { end, isolateStart: true } }) });
				return waveData(await readFile(join(output, asset + '.wav')));
			}
			const pcm = await render('51'.repeat(16), 0, timelineStartFrame + durationFrames);
			const full = stereoToneMagnitude(pcm, 6_000, 440, 1, sampleRate);
			assert.ok(full > .035, 'the pre-trim controller routes the lower note right');
			assert.ok(stereoToneMagnitude(pcm, 6_000, 880, 1, sampleRate) > .035);
			for (let frame = 0; frame < 15_600; ++frame) assert.ok(pcm.readFloatLE(frame * 8) === 0, `left silence at frame ${frame}`);
			const volume = 64 / 127;
			const assertToneLevel = (audio: Buffer, at: number, plane: 0 | 1, gain: number) => {
				const measured = stereoToneMagnitude(audio, at, 440, plane, sampleRate) / full;
				assert.ok(Math.abs(measured - gain) < .003, `expected ${gain} at frame ${at} on channel ${plane}, got ${measured}`);
			};
			assertToneLevel(pcm, 9_600, 1, volume);
			assertToneLevel(pcm, 15_600, 0, volume);
			assertToneLevel(pcm, 15_600, 1, 0);
			assertToneLevel(pcm, 18_000, 0, volume * 32 / 127);
			assertToneLevel(pcm, 21_600, 0, volume);
			assert.ok(stereoToneMagnitude(pcm, 18_000, 880, 1, sampleRate) > .035, 'channel 16 retains its own state');

			const cropped = await render('52'.repeat(16), 10_800, 24_000);
			assertToneLevel(cropped, 1_200, 1, volume);
			assertToneLevel(cropped, 4_800, 0, volume);
			assertToneLevel(cropped, 7_200, 0, volume * 32 / 127);
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

function stereoToneMagnitude(data: Buffer, first: number, frequency: number, channel: 0 | 1, sampleRate: number) {
	const frames = 2_400;
	let real = 0, imaginary = 0;
	for (let frame = 0; frame < frames; ++frame) {
		const sample = data.readFloatLE((first + frame) * 8 + channel * 4);
		const phase = 2 * Math.PI * frequency * frame / sampleRate;
		real += sample * Math.cos(phase);
		imaginary += sample * Math.sin(phase);
	}
	return 2 * Math.hypot(real, imaginary) / frames;
}

test('Tracktion renders, edits, saves and archives an inline MIDI clip without WAV media', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable, 'Build the Tracktion peer first.');
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-midi-'));
	const projectDirectory = join(root, 'Edit');
	const exchangeDirectory = join(root, 'exchange');
	const output = join(exchangeDirectory, 'output');
	const editPath = join(projectDirectory, 'project.tracktionedit');
	const options = { executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), mode: 'open' } as const;
	try {
		await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
		await writeFile(editPath, `<EDIT soundscaperProjectSampleRate="48000" alwaysUseRelativePaths="1">
			<TRACK id="10" name="Oscillator">
				<PLUGIN type="4osc" id="11" enabled="1"/>
				<PLUGIN type="volume" id="12" enabled="1"/>
				<MIDICLIP id="13" name="Native notes" start="0.125" length="0.75" offset="0">
					<SEQUENCE ver="1" channelNumber="1"><NOTE p="69" b="0.25" l="0.75" v="100" c="0"/></SEQUENCE>
				</MIDICLIP>
			</TRACK>
		</EDIT>`);
		const first = launchTracktionPeer(options);
		try {
			const [track] = (await first.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(track);
			const [clip] = (await first.request({ kind: 'clips', revision: 0, trackId: track.id, offset: 0 })).clips;
			assert.ok(clip);
			assert.deepEqual([clip.name, clip.start, clip.end], ['Native notes', 6_000, 42_000]);
			const moved = await first.request({ kind: 'moveClip', revision: 0, clipId: clip.id, trackId: track.id, start: 12_000 });
			assert.equal(moved.placedClip?.clip.start, 12_000);
			await first.request({ kind: 'save', revision: 1 });
		} finally { await first.close(); }

		const reopened = launchTracktionPeer(options);
		try {
			const render = '11'.repeat(16);
			await reopened.request({ kind: 'render', revision: 0, asset: render });
			const pcm = waveData(await readFile(join(output, `${render}.wav`)));
			assert.equal(pcm.length, 48_000 * 4);
			assertTone(pcm, 24_000, 4_800, 440);
			assert.ok(pcm.subarray(0, 16_000 * 4).every((byte) => byte === 0), 'The MIDI note onset moves with the clip.');

			const archive = '22'.repeat(16);
			await reopened.request({ kind: 'archive', revision: 0, asset: archive });
			const files = unzipSync(await readFile(join(output, `${archive}.zip`)));
			assert.deepEqual(Object.keys(files).sort(), ['project.tracktionedit', 'project_info.json']);
			assert.match(new TextDecoder().decode(files['project.tracktionedit']), /<NOTE\b[^>]+\bp="69"/u);
		} finally { await reopened.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('Tracktion opens legacy MIDI as native notes even when the archived PCM is silent', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable, 'Build the Tracktion peer first.');
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-legacy-midi-'));
	const projects = join(root, 'Projects');
	let selected = join(root, 'MIDI session.sscape');
	const output = join(root, 'mix.wav');
	const owner = {};
	const service = new TracktionProjectService({
		scratchRoot: join(root, 'scratch'), isOwnerCurrent: (caller) => caller === owner,
		chooseCreateDirectory: async () => projects, chooseOpenProject: async () => selected,
		chooseWave: async () => null, chooseExport: async () => output,
		startPeer: async (options) => launchTracktionPeer({ ...options, executable }),
	});
	try {
		await mkdir(projects);
		const legacy = await legacyMidiArchive();
		await writeFile(selected, Buffer.from(await legacy.arrayBuffer()));
		const opened = await service.request(owner, { kind: 'open' });
		assert.ok(opened && 'sessionId' in opened);
		const [track] = opened.project.tracks;
		assert.ok(track);
		assert.equal(track.name, 'Legacy keys');
		const listed = await service.request(owner, { kind: 'clips', sessionId: opened.sessionId, trackId: track.id, revision: 0, offset: 0 });
		assert.ok(listed && 'clips' in listed && listed.clips[0]);
		const [{ start, end, sourceOffset }] = listed.clips;
		assert.deepEqual([start, end, sourceOffset], [12_000, 42_000, 6_000]);
		const folder = join(projects, opened.name);
		assert.deepEqual(await readdir(join(folder, 'media')), [], 'A MIDI-only project has no generated WAV dependency.');
		const edit = await readFile(join(folder, 'project.tracktionedit'), 'utf8');
		assert.match(edit, /<SEQUENCE\b[^>]+\bchannelNumber="2"/u);
		await service.request(owner, { kind: 'render', sessionId: opened.sessionId, revision: 0 });
		const pcm = waveData(await readFile(output));
		assert.equal(pcm.length, 42_000 * 4);
		assert.ok(pcm.subarray(0, 17_000 * 4).every((byte) => byte === 0), 'The trimmed source offset preserves the note onset.');
		assertTone(pcm, 19_200, 4_800, 440);

		selected = join(root, 'Compound meter.sscape');
		await writeFile(selected, Buffer.from(await (await legacyMidiArchive({ compoundMeter: true })).arrayBuffer()));
		const compound = await service.request(owner, { kind: 'open' });
		assert.ok(compound && 'sessionId' in compound);
		await service.request(owner, { kind: 'render', sessionId: compound.sessionId, revision: 0 });
		const compoundPcm = waveData(await readFile(output));
		assert.equal(compoundPcm.length, pcm.length);
		assert.ok(compoundPcm.subarray(0, 17_000 * 4).every((byte) => byte === 0));
		assertTone(compoundPcm, 19_200, 4_800, 440);

		selected = join(root, 'MIDI expression.sscape');
		await writeFile(selected, Buffer.from(await (await legacyMidiArchive({ pitchBend: true })).arrayBuffer()));
		const expressive = await service.request(owner, { kind: 'open' });
		assert.ok(expressive && 'sessionId' in expressive);
		await service.request(owner, { kind: 'render', sessionId: expressive.sessionId, revision: 0 });
		const bent = waveData(await readFile(output));
		assertTone(bent, 19_200, 4_800, 440);
		assertTone(bent, 25_200, 4_800, 493.88);

		selected = join(root, 'Changing time.sscape');
		await writeFile(selected, Buffer.from(await (await legacyMidiArchive({ timingChanges: true })).arrayBuffer()));
		const changing = await service.request(owner, { kind: 'open' });
		assert.ok(changing && 'sessionId' in changing);
		await service.request(owner, { kind: 'render', sessionId: changing.sessionId, revision: 0 });
		const changed = waveData(await readFile(output));
		assert.equal(changed.length, pcm.length);
		assert.ok(changed.subarray(0, 17_900 * 4).every(byte => byte === 0));
		assertTone(changed, 19_200, 4_800, 440);
		assert.ok(changed.subarray(32_000 * 4, 35_900 * 4).every(byte => byte === 0));
		assertTone(changed, 37_200, 2_400, 880);

		selected = join(root, 'Linked clip speed.sscape');
		await writeFile(selected, Buffer.from(await (await legacyMidiArchive({ pitchBend: true, linkSpeed: true })).arrayBuffer()));
		const retimed = await service.request(owner, { kind: 'open' });
		assert.ok(retimed && 'sessionId' in retimed);
		await service.request(owner, { kind: 'render', sessionId: retimed.sessionId, revision: 0 });
		const linked = waveData(await readFile(output));
		assert.equal(linked.length, 27_000 * 4);
		assert.ok(linked.subarray(0, 14_900 * 4).every(byte => byte === 0));
		assertTone(linked, 15_400, 2_400, 880);
		assertTone(linked, 18_400, 2_400, 987.76);
		await service.request(owner, { kind: 'render', sessionId: retimed.sessionId, revision: 0, start: 18_400, end: 21_000 });
		const crop = waveData(await readFile(output));
		assert.equal(crop.length, 2_600 * 4);
		assertTone(crop, 120, 2_400, 987.76);
	} finally {
		try { await service.dispose(); }
		finally { await rm(root, { recursive: true, force: true }); }
	}
});

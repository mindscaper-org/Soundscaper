/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { createTracktionOfflineRender } from '../../../desktop/tracktion-offline-effects.ts';
import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { createNativePluginEffect } from '../../../src/common/editor/native-plugin-effect.ts';
import { createMidiClip, createMidiTrack } from '../../../src/common/editor/midi-factory.ts';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';
import { buildLegacyTracktionEdit } from '../../../src/soundscaper/tracktion-legacy-edit.ts';
import { waveData, wavFixture } from './wave_fixture.ts';

void test('a saved stereo clip plug-in binds once and processes only its own clip in the Tracktion render', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const source = { id: 'tone', sampleRate: 48_000, frameCount: 6_000, channelCount: 2 };
	const identity = { format: 'clap', stablePluginId: 'test.clip-gain', binarySha256: 'a'.repeat(64) };
	const instanceId = 'saved-clip-gain';
	const sha256 = 'b'.repeat(64);
	const effect = createNativePluginEffect({ id: 'gain', context: identity, params: { instanceId, latencyFrames: 0 } });
	const project = createSoundscaperProject({ sources: [source],
		tracks: [{ id: 'voice', type: 'audio', clipIds: ['wet', 'dry'] }],
		clips: [
			{ id: 'wet', sourceId: source.id, durationFrames: 6_000, sourceDurationFrames: 6_000, effects: [effect] },
			{ id: 'dry', sourceId: source.id, timelineStartFrame: 8_000, durationFrames: 6_000, sourceDurationFrames: 6_000 },
		],
		nativePluginStates: [{ ...identity, instanceId, enabled: true, bypassed: false, continuity: 'live', latencySamples: 0,
			stateBody: { kind: 'native-plugin-state', bodyId: `native-plugin-state:${sha256}`, byteLength: 1, sha256 } }],
	});
	const { edit, media } = buildLegacyTracktionEdit(project, { timelineOnly: true, renderNativePlugins: true });
	const item = media.get(source.id);
	assert.ok(item);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-native-clip-rack-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange');
	const output = join(exchangeDirectory, 'output');
	let opened = 0;
	let closed = 0;
	try {
		await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
		await Promise.all([writeFile(join(projectDirectory, item.path), wavFixture(source.frameCount)),
			writeFile(join(projectDirectory, 'project.tracktionedit'), edit)]);
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), mode: 'open' },
			() => createTracktionOfflineRender({
				async openStereo(saved, rate, frames, state) {
					assert.deepEqual(saved, { format: 'clap', stableId: identity.stablePluginId, sha256: identity.binarySha256 });
					assert.deepEqual([rate, frames], [48_000, 128]);
					assert.deepEqual(state, Uint8Array.of(2));
					opened++;
					return { latencyFrames: 0, async process(input, output) {
						input.forEach((plane, channel) => output[channel]!.set(plane.map(sample => sample * state[0]!)));
					}, async close() { closed++; } };
				},
			}, async digest => {
				assert.equal(digest, sha256);
				return Uint8Array.of(2);
			}));
		try {
			const asset = '62'.repeat(16);
			await peer.request({ kind: 'renderPcm', revision: 0, start: 0, end: 14_000, asset });
			const pcm = waveData(await readFile(join(output, `${asset}.wav`)));
			for (const [frame, expected] of [[2000, .25], [7000, 0], [10000, .125]] as const) {
				assert.ok(Math.abs(pcm.readFloatLE(frame * 8) - expected) < 1e-6, `left at frame ${frame}`);
				assert.ok(Math.abs(pcm.readFloatLE(frame * 8 + 4) + expected / 2) < 1e-6, `right at frame ${frame}`);
			}
			assert.equal(opened, 1);
			assert.equal(closed, 1);
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

void test('a cropped clip rack feeds its long tail without processing another clip on the same track', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const source = { id: 'tone', sampleRate: 48_000, frameCount: 12_000, channelCount: 2 };
	const delay = { id: 'delay', type: 'delay', enabled: true, params: { time: 4.5, mix: 1, feedback: 0 } };
	const project = createSoundscaperProject({ sources: [source],
		tracks: [{ id: 'voice', type: 'audio', clipIds: ['wet', 'dry'] }],
		clips: [
			{ id: 'wet', sourceId: source.id, durationFrames: source.frameCount, sourceDurationFrames: source.frameCount, effects: [delay] },
			{ id: 'dry', sourceId: source.id, timelineStartFrame: 3000, sourceStartFrame: 2000, durationFrames: 4000, sourceDurationFrames: 4000 },
		],
	});
	const { edit, media } = buildLegacyTracktionEdit(project);
	const item = media.get(source.id);
	assert.ok(item);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-clip-rack-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange');
	const output = join(exchangeDirectory, 'output');
	try {
		await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
		await Promise.all([writeFile(join(projectDirectory, item.path), wavFixture(source.frameCount)),
			writeFile(join(projectDirectory, 'project.tracktionedit'), edit)]);
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), mode: 'open' });
		try {
			const offset = 216_000;
			const end = offset + 16_000;
			const asset = 'a'.repeat(32);
			await peer.request({ kind: 'renderPcm', revision: 0, start: 0, end, asset,
				clipInput: { end: 8000, isolateStart: false } });
			const pcm = waveData(await readFile(join(output, `${asset}.wav`)));
			assert.equal(pcm.length, end * 8);
			for (const [frame, gain] of [
				[2500, 0], [4500, 1], [9000, 0],
				[offset + 1000, 1], [offset + 7998, 1], [offset + 8150, 0], [offset + 11_000, 0],
			] as const) {
				assert.ok(Math.abs(pcm.readFloatLE(frame * 8) - gain * .125) < 1e-6, `left at ${frame}`);
				assert.ok(Math.abs(pcm.readFloatLE(frame * 8 + 4) + gain * .0625) < 1e-6, `right at ${frame}`);
			}
			assert.equal((await peer.request({ kind: 'project', offset: 0 })).revision, 0);
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

void test('one MIDI clip rack gates both channels together and keeps its cropped delay tail', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const sampleRate = 48_000, length = 24_000, delay = 216_000, inputEnd = 12_000;
	const wet = createMidiClip({ id: 'wet', sourceId: 'notes', durationFrames: length,
		notes: [
			{ id: 'low', pitch: 69, startFrame: 0, durationFrames: length, channel: 0, velocity: 100 },
			{ id: 'high', pitch: 81, startFrame: 0, durationFrames: length, channel: 15, velocity: 100 },
		],
		effects: [
			{ id: 'gate', type: 'gate', enabled: true, params: { threshold: -20, rangeDb: -80, attack: 0, release: .01, hold: .25 } },
			{ id: 'delay', type: 'delay', enabled: true, params: { time: delay / sampleRate, feedback: 0, mix: 1 } },
		],
	});
	const dry = createMidiClip({ id: 'dry', sourceId: 'notes', timelineStartFrame: 1_200, durationFrames: 7_200,
		notes: [{ id: 'dry', pitch: 57, startFrame: 0, durationFrames: 7_200, channel: 0, velocity: 100 }],
	});
	const project = createSoundscaperProject({ sampleRate, sources: [{ id: 'notes', sampleRate, frameCount: length, channelCount: 2 }],
		clips: [wet, dry], tracks: [createMidiTrack({ id: 'keys', instrument: 'sine', clipIds: [wet.id, dry.id] })] });
	const { edit } = buildLegacyTracktionEdit(project, { timelineOnly: true });
	const root = await mkdtemp(join(tmpdir(), 'tracktion-midi-rack-'));
	const projectDirectory = join(root, 'edit');
	const exchangeDirectory = join(root, 'exchange');
	const output = join(exchangeDirectory, 'output');
	try {
		await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
		await writeFile(join(projectDirectory, 'project.tracktionedit'), edit);
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), mode: 'open' });
		try {
			const end = delay + 16_000;
			const asset = '41'.repeat(16);
			await peer.request({ kind: 'renderPcm', revision: 0, start: 0, end, asset,
				clipInput: { end: inputEnd, isolateStart: false } });
			const pcm = waveData(await readFile(join(output, asset + '.wav')));
			assert.equal(pcm.length, end * 8);
			const dryTone = magnitude(pcm, 2_400, 220, sampleRate);
			assert.ok(dryTone > .04 && dryTone < .1, `expected a dry tone below the gate threshold, got ${dryTone}`);
			for (const frequency of [440, 880]) {
				assert.ok(magnitude(pcm, 2_400, frequency, sampleRate) < .001, 'the processed clip is wet-only');
				const ratio = magnitude(pcm, delay + 6_000, frequency, sampleRate) / dryTone;
				assert.ok(ratio > .9 && ratio < 1.1, `the combined input opens the gate for ${frequency} Hz, got ${ratio}`);
			}
			assert.ok(magnitude(pcm, delay + 2_400, 220, sampleRate) < .001, 'the overlapping dry clip never reaches the delay');
			assert.ok(pcm.subarray((delay + inputEnd) * 8).every(byte => byte === 0), 'the delay repeats only the surviving input');

			await peer.request({ kind: 'deleteRange', revision: 0, mode: 'allTracks', trackId: null, start: 4_800, end: 7_200 });
			const split = '42'.repeat(16);
			await peer.request({ kind: 'renderPcm', revision: 1, start: 0, end, asset: split });
			const joined = waveData(await readFile(join(output, split + '.wav')));
			for (const frequency of [440, 880]) {
				const ratio = magnitude(joined, delay + 9_600, frequency, sampleRate) / dryTone;
				assert.ok(ratio > .9 && ratio < 1.1, `both channels reach the right split's rack, got ${ratio} at ${frequency} Hz`);
			}
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

function magnitude(data: Buffer, first: number, frequency: number, sampleRate: number) {
	const frames = 2_400;
	let real = 0, imaginary = 0;
	for (let index = 0; index < frames; index++) {
		const sample = data.readFloatLE((first + index) * 8);
		const phase = 2 * Math.PI * frequency * index / sampleRate;
		real += sample * Math.cos(phase);
		imaginary += sample * Math.sin(phase);
	}
	return 2 * Math.hypot(real, imaginary) / frames;
}

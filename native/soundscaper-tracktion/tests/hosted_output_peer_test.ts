/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { createAudacityLiveProcessor } from '../../../src/common/editor/audacity-effects/live.js';
import { createBitcrusherProcessor } from '../../../src/common/editor/first-party-effects/bitcrusher/dsp.js';
import { createDeesserProcessor } from '../../../src/common/editor/first-party-effects/deesser/dsp.ts';
import { createMultibandCompressorProcessor } from '../../../src/common/editor/first-party-effects/multiband-compressor/dsp.ts';
import { createStandardDelayProcessor } from '../../../src/common/editor/first-party-effects/standard/delay-dsp.ts';
import { createTremoloProcessor } from '../../../src/common/editor/first-party-effects/standard/tremolo-dsp.ts';
import { createVocoderProcessor } from '../../../src/common/editor/first-party-effects/standard/vocoder-dsp.ts';
import { initializePffft } from '../../../src/common/editor/pffft.js';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';
import { buildLegacyTracktionEdit } from '../../../src/soundscaper/tracktion-legacy-edit.ts';
import type { TracktionTransportView } from '../../../src/soundscaper/tracktion-project-contract.ts';
import { tracktionRackEffectId, tracktionRackSettings } from '../../../src/soundscaper/tracktion-rack-settings-contract.ts';
import { multichannelRackCases, multichannelRackProject } from './multichannel_rack_fixture.ts';
import { pcm16Fixture, wavFixture } from './wave_fixture.ts';

test('Tracktion changes playback worker limits while stopped and keeps the effected PCM identical', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const sampleRate = 48_000;
	const source = { id: 'worker-audio', sampleRate, frameCount: 4_096, channelCount: 2 };
	const tracks = [1, 2, 3, 4].map(index => ({ id: `track-${index}`, type: 'audio' as const, clipIds: [`clip-${index}`],
		effects: [{ id: `tremolo-${index}`, type: 'tremolo' as const, enabled: true, params: { rate: index, depth: .5 } }] }));
	const project = createSoundscaperProject({ sampleRate, sources: [source], tracks,
		clips: tracks.map(track => ({ id: track.clipIds[0], sourceId: source.id, durationFrames: source.frameCount })) });
	const { edit, media } = buildLegacyTracktionEdit(project);
	const item = media.get(source.id);
	assert.ok(item);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-workers-'));
	try {
		const directory = join(root, 'edit');
		await mkdir(join(directory, 'media'), { recursive: true });
		await Promise.all([writeFile(join(directory, item.path), pcm16Fixture([.05, -.06].map(x => new Float32Array(source.frameCount).fill(x)), sampleRate)),
			writeFile(join(directory, 'project.tracktionedit'), edit)]);
		const listen = async (workers: number) => {
			const peer = launchTracktionPeer({ executable, projectDirectory: directory, exchangeDirectory: join(root, `exchange-${workers}`),
				stateDirectory: join(root, `state-${workers}`), mode: 'open' });
			try {
				await assert.rejects(peer.request({ kind: 'setPlaybackWorkers', workers: 9 }), /worker count/u);
				const actual = await peer.request({ kind: 'setPlaybackWorkers', workers });
				assert.ok(actual.workerCount <= workers);
				if (availableParallelism() > workers) assert.equal(actual.workerCount, workers);
				let ready = await peer.request({ kind: 'prepareHostedOutput', sampleRate });
				for (let attempt = 0; !ready.ready && attempt < 100; attempt++) {
					await setTimeout(20);
					ready = await peer.request({ kind: 'prepareHostedOutput', sampleRate });
				}
				assert.equal(ready.ready, true);
				assert.equal((await peer.request({ kind: 'play', frame: 0 })).playing, true);
				await assert.rejects(peer.request({ kind: 'setPlaybackWorkers', workers }), /Stop Tracktion playback/u);
				const { pcm, frames } = await peer.request({ kind: 'readHostedOutput', blocks: 16 });
				assert.equal(frames, 2_048);
				await peer.request({ kind: 'stop' });
				assert.equal((await peer.request({ kind: 'setPlaybackWorkers', workers: 0 })).workerCount, 0);
				return Buffer.from(pcm, 'base64');
			} finally { await peer.close(); }
		};
		const serial = await listen(0);
		const parallel = await listen(2);
		let energy = 0;
		for (let i = 0; i < serial.length; i += 4) {
			const sample = serial.readFloatLE(i);
			energy += sample * sample;
			assert.ok(Math.abs(sample - parallel.readFloatLE(i)) < 1e-6, `byte ${i}: ${sample} and ${parallel.readFloatLE(i)}`);
		}
		assert.ok(energy > 20);
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('Tracktion changes the saved Limiter ceiling without restarting audio or release', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const sampleRate = 48_000, boundary = 8 * 128;
	const source = { id: 'programme', sampleRate, frameCount: 12_000, channelCount: 2 };
	const initial = { ceiling: -18, lookahead: .00831, release: .02 };
	const next = { ...initial, ceiling: -6, release: .023 };
	const project = createSoundscaperProject({ sampleRate, sources: [source],
		tracks: [{ id: 'track', type: 'audio', clipIds: ['clip'], effects: [{ id: 'limiter', type: 'limiter', enabled: true, params: initial }] }],
		clips: [{ id: 'clip', sourceId: source.id, durationFrames: source.frameCount }] });
	const { edit, media } = buildLegacyTracktionEdit(project);
	const item = media.get(source.id);
	assert.ok(item);
	const input = [.125, -.25].map(sample => new Float32Array(source.frameCount).fill(sample));
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-saved-limiter-'));
	try {
		const projectDirectory = join(root, 'edit');
		await mkdir(join(projectDirectory, 'media'), { recursive: true });
		await Promise.all([writeFile(join(projectDirectory, item.path), pcm16Fixture(input, sampleRate)),
			writeFile(join(projectDirectory, 'project.tracktionedit'), edit)]);
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory: join(root, 'exchange'),
			stateDirectory: join(root, 'state'), mode: 'open' });
		try {
			let ready = await peer.request({ kind: 'prepareHostedOutput', sampleRate });
			for (let attempt = 0; !ready.ready && attempt < 100; attempt++) {
				await setTimeout(20);
				ready = await peer.request({ kind: 'prepareHostedOutput', sampleRate });
			}
			assert.equal(ready.ready, true);
			await peer.request({ kind: 'play', frame: 0 });
			const rackId = tracktionRackEffectId('track', 'track', 'limiter');
			const delay = Math.ceil(initial.lookahead * sampleRate);
			const beforeGain = 10 ** (initial.ceiling / 20) / .25;
			const expectOutput = async (gainAt: (frame: number) => number, start = 0) => {
				const { pcm, frames } = await peer.request({ kind: 'readHostedOutput', blocks: 8 });
				const bytes = Buffer.from(pcm, 'base64');
				assert.equal(frames, boundary);
				for (let frame = start; frame < frames; frame++) for (const [channel, plane] of input.entries()) {
					const index = (Math.floor(frame / 128) * 256 + channel * 128 + frame % 128) * 4;
					assert.ok(Math.abs(bytes.readFloatLE(index) - plane[frame]! * gainAt(frame)) < 2e-6, `channel ${channel}, frame ${frame}`);
				}
			};
			await expectOutput(frame => frame < delay ? 0 : beforeGain, delay + 64);
			await assert.rejects(peer.request({ kind: 'setRackEffectSettings', rackId, effectType: 'limiter',
				settings: tracktionRackSettings('limiter', { ...next, lookahead: .1 }) }), /topology/u);
			assert.equal((await peer.request({ kind: 'setRackEffectSettings', rackId, effectType: 'limiter', settings: next })).playing, true);
			await expectOutput(frame => 1 + (beforeGain - 1) * Math.exp(-(frame + 1) / (next.release * sampleRate)));
			await peer.request({ kind: 'seek', frame: 4097 });
			await expectOutput(frame => frame < delay ? 0 : 1, 64);
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

for (const sampleRate of [48_000, 44_100, 96_000]) test(`Tracktion streams its Edit at ${sampleRate} Hz on the hosted device`, async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const source = { id: 'guide', sampleRate: 48_000, frameCount: 12_345, channelCount: 2 };
	const project = createSoundscaperProject({ sampleRate: source.sampleRate, sources: [source],
		tracks: [{ id: 'track', type: 'audio', gain: .5, clipIds: ['clip'] }],
		clips: [{ id: 'clip', sourceId: source.id, durationFrames: source.frameCount, sourceDurationFrames: source.frameCount }] });
	const { edit, media } = buildLegacyTracktionEdit(project);
	const item = media.get(source.id);
	assert.ok(item);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-hosted-output-'));
	const projectDirectory = join(root, 'project');
	try {
		await mkdir(join(projectDirectory, 'media'), { recursive: true });
		const wave = wavFixture(source.frameCount);
		const sameRate = sampleRate === source.sampleRate;
		const tone = (frame: number, rate: number) => Math.sin(2 * Math.PI * 480 * frame / rate);
		for (let frame = 0; frame < source.frameCount; frame++) {
			const left = sameRate ? 2048 + frame % 997 : Math.round(4096 * tone(frame, source.sampleRate));
			wave.writeInt16LE(left, 44 + frame * 4);
		}
		await Promise.all([writeFile(join(projectDirectory, item.path), wave), writeFile(join(projectDirectory, 'project.tracktionedit'), edit)]);
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory: join(root, 'exchange'),
			stateDirectory: join(root, 'state'), mode: 'open' });
		try {
			const start = 523;
			const first = Math.round(start * sampleRate / source.sampleRate);
			const end = Math.round(source.frameCount * sampleRate / source.sampleRate);
			await peer.request({ kind: 'seek', frame: start });
			let ready = await peer.request({ kind: 'prepareHostedOutput', sampleRate });
			for (let attempt = 0; !ready.ready && attempt < 100; attempt++) {
				await setTimeout(20);
				ready = await peer.request({ kind: 'prepareHostedOutput', sampleRate });
			}
			assert.equal(ready.ready, true);
			assert.equal((await peer.request({ kind: 'project', offset: 0 })).sampleRate, source.sampleRate);
			assert.equal((await peer.request({ kind: 'play', frame: start })).playing, true);
			let frame = first;
			for (let packet = 0; packet < 32; packet++) {
				const { pcm, frames, ended } = await peer.request({ kind: 'readHostedOutput', blocks: 8 });
				const data = Buffer.from(pcm, 'base64');
				assert.equal(data.byteLength, Math.ceil(frames / 128) * 1024);
				for (let offset = 0; offset < frames; offset++, frame++) {
					// Tracktion fades its playback discontinuity over the first samples.
					if (frame - first < 64 || (!sameRate && end - frame < 64)) continue;
					const index = (Math.floor(offset / 128) * 256 + offset % 128) * 4;
					const expected = sameRate ? (2048 + frame % 997) / 65536 : .0625 * tone(frame, sampleRate);
					assert.ok(Math.abs(data.readFloatLE(index) - expected) < (sameRate ? 1e-7 : .006), `left frame ${frame}`);
					assert.ok(Math.abs(data.readFloatLE(index + 512) + .03125) < 1e-7, `right frame ${frame}`);
				}
				if (ended) break;
			}
			assert.equal(frame, end);
			assert.deepEqual(await peer.request({ kind: 'completeHostedPlayback' }), { frame: source.frameCount, playing: false, recording: false });
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('Tracktion filters a high-clock Edit before it reaches a lower-rate device', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const sampleRate = 768_000, deviceRate = 48_000;
	const source = { id: 'guide', sampleRate, frameCount: sampleRate, channelCount: 2 };
	const project = createSoundscaperProject({ sampleRate, sources: [source],
		tracks: [{ id: 'track', type: 'audio', clipIds: ['clip'] }],
		clips: [{ id: 'clip', sourceId: source.id, durationFrames: source.frameCount }] });
	const { edit, media } = buildLegacyTracktionEdit(project, { timelineOnly: true });
	const asset = media.get(source.id);
	assert.ok(asset);
	const tones = [1_000, 20_000, 35_000];
	const sourcePcm = Float32Array.from({ length: source.frameCount }, (_, frame) =>
		.1 * tones.reduce((sum, frequency) => sum + Math.sin(2 * Math.PI * frequency * frame / sampleRate), 0));
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-hosted-decimation-'));
	const projectDirectory = join(root, 'project');
	try {
		await mkdir(join(projectDirectory, 'media'), { recursive: true });
		await Promise.all([writeFile(join(projectDirectory, asset.path), pcm16Fixture([sourcePcm, sourcePcm], sampleRate)),
			writeFile(join(projectDirectory, 'project.tracktionedit'), edit)]);
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory: join(root, 'exchange'),
			stateDirectory: join(root, 'state'), mode: 'open' });
		try {
			let ready = await peer.request({ kind: 'prepareHostedOutput', sampleRate: deviceRate });
			for (let attempt = 0; !ready.ready && attempt < 100; attempt++) {
				await setTimeout(20);
				ready = await peer.request({ kind: 'prepareHostedOutput', sampleRate: deviceRate });
			}
			assert.equal(ready.ready, true);
			assert.equal((await peer.request({ kind: 'play', frame: 0 })).playing, true);
			const samples: number[] = [];
			while (samples.length < deviceRate / 2) {
				const { frames, pcm } = await peer.request({ kind: 'readHostedOutput', blocks: 8 });
				assert.ok(frames > 0);
				const data = Buffer.from(pcm, 'base64');
				for (let frame = 0; frame < frames; frame++) {
					const offset = (Math.floor(frame / 128) * 256 + frame % 128) * 4;
					samples.push(data.readFloatLE(offset));
				}
			}
			const middle = samples.slice(12_000, 24_000);
			const amplitude = (frequency: number) => {
				let sine = 0, cosine = 0;
				for (const [frame, sample] of middle.entries()) {
					const phase = 2 * Math.PI * frequency * frame / deviceRate;
					sine += sample * Math.sin(phase);
					cosine += sample * Math.cos(phase);
				}
				return 2 * Math.hypot(sine, cosine) / middle.length;
			};
			assert.ok(amplitude(1_000) > .095);
			assert.ok(amplitude(20_000) > .09);
			const alias = amplitude(13_000);
			assert.ok(alias < .001, `13 kHz alias at ${alias} amplitude`);
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('Bitcrusher restarts its hold and dither after a hosted seek and replay', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const scenario = multichannelRackCases.find(({ label }) => label === 'narrowing Master Bitcrusher');
	assert.ok(scenario);
	const { params } = scenario;
	const { project, source, pcm } = multichannelRackProject(scenario);
	const { edit, media } = buildLegacyTracktionEdit(project);
	const item = media.get(source.id);
	assert.ok(item);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-bitcrusher-output-'));
	try {
		const projectDirectory = join(root, 'edit');
		await mkdir(join(projectDirectory, 'media'), { recursive: true });
		await Promise.all([writeFile(join(projectDirectory, item.path), pcm16Fixture(pcm, source.sampleRate)),
			writeFile(join(projectDirectory, 'project.tracktionedit'), edit)]);
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory: join(root, 'exchange'),
			stateDirectory: join(root, 'state'), mode: 'open' });
		try {
			const first = 8_113, second = 18_401;
			await peer.request({ kind: 'seek', frame: first });
			let ready = await peer.request({ kind: 'prepareHostedOutput', sampleRate: source.sampleRate });
			for (let attempt = 0; !ready.ready && attempt < 100; attempt++) {
				await setTimeout(20);
				ready = await peer.request({ kind: 'prepareHostedOutput', sampleRate: source.sampleRate });
			}
			assert.equal(ready.ready, true);
			async function verify(start: number, label: string) {
				const length = 1024;
				const input = pcm.slice(0, 2).map(plane => plane.subarray(start, start + length));
				const expected = input.map(() => new Float32Array(length));
				createBitcrusherProcessor({ params, channelCount: 2 }).processBlock(input, expected, length);
				const { pcm: samples, frames } = await peer.request({ kind: 'readHostedOutput', blocks: 8 });
				assert.equal(frames, length);
				const bytes = Buffer.from(samples, 'base64');
				for (let frame = 64; frame < length; frame++) for (const [channel, plane] of expected.entries()) {
					const offset = (Math.floor(frame / 128) * 256 + channel * 128 + frame % 128) * 4;
					assert.ok(Math.abs(bytes.readFloatLE(offset) - plane[frame]!) < 2e-6, `${label} channel ${channel}, frame ${frame}`);
				}
			}
			await peer.request({ kind: 'play', frame: first });
			await verify(first, 'play');
			await peer.request({ kind: 'seek', frame: second });
			await verify(second, 'seek');
			await peer.request({ kind: 'stop' });
			await peer.request({ kind: 'play', frame: first });
			await verify(first, 'replay');
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

for (const label of ['track Tremolo', 'narrowing Master Audacity Echo'] as const) {
	test(`Tracktion retains ${label} history when a hosted rack control changes`, async () => {
		const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
		assert.ok(executable);
		const scenario = multichannelRackCases.find(item => item.label === label);
		assert.ok(scenario?.type === 'tremolo' || scenario?.type === 'audacity-echo');
		const { project, source, pcm } = multichannelRackProject(scenario);
		const { edit, media } = buildLegacyTracktionEdit(project);
		const tremolo = scenario.type === 'tremolo';
		const pluginId = (tremolo ? /<PLUGIN type="soundscaperTremolo" id="(\d+)"/u : /<PLUGIN type="delay" id="(\d+)"/u).exec(edit)?.[1];
		const item = media.get(source.id);
		assert.ok(pluginId && item);
		const count = 3 * 1024;
		const boundary = 1024;
		const input = pcm.slice(0, 2).map(plane => plane.subarray(0, count));
		const expected = input.map(() => new Float32Array(count));
		if (tremolo) {
			const processor = createTremoloProcessor({ params: scenario.params, sampleRate: source.sampleRate, channelCount: 2 });
			processor.processBlock(input, expected, boundary);
			processor.updateParams({ frequency: 12.5 });
			processor.processBlock(input.map(plane => plane.subarray(boundary)), expected.map(plane => plane.subarray(boundary)), count - boundary);
		} else {
			const lag = Math.floor(scenario.params.delaySeconds * source.sampleRate);
			for (const [channel, signal] of input.entries()) {
				const plane = expected[channel]!;
				for (let frame = 0; frame < count; frame++) {
					plane[frame] = signal[frame]! + (plane[frame - lag] ?? 0) * (frame < boundary ? scenario.params.decay : .3);
				}
			}
		}
		const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-rack-controls-'));
		try {
			const projectDirectory = join(root, 'edit');
			await mkdir(join(projectDirectory, 'media'), { recursive: true });
			await Promise.all([writeFile(join(projectDirectory, item.path), pcm16Fixture(pcm, source.sampleRate)),
				writeFile(join(projectDirectory, 'project.tracktionedit'), edit)]);
			const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory: join(root, 'exchange'),
				stateDirectory: join(root, 'state'), mode: 'open' });
			try {
				let ready = await peer.request({ kind: 'prepareHostedOutput', sampleRate: source.sampleRate });
				for (let attempt = 0; !ready.ready && attempt < 100; attempt++) {
					await setTimeout(20);
					ready = await peer.request({ kind: 'prepareHostedOutput', sampleRate: source.sampleRate });
				}
				assert.equal(ready.ready, true);
				await peer.request({ kind: 'play', frame: 0 });
				for (let start = 0; start < count; start += boundary) {
					if (start === boundary) {
						const reply: TracktionTransportView = await peer.request({ kind: 'setRackControl', pluginId, control: tremolo ? 'frequency' : 'decay', value: tremolo ? 12.5 : .3 });
						assert.equal(reply.playing, true);
					}
					const { pcm: data, frames } = await peer.request({ kind: 'readHostedOutput', blocks: 8 });
					assert.equal(frames, boundary);
					const bytes = Buffer.from(data, 'base64');
					for (let offset = Math.max(0, 64 - start); offset < frames; offset++) {
						for (const [channel, plane] of expected.entries()) {
							const index = (Math.floor(offset / 128) * 256 + channel * 128 + offset % 128) * 4;
							assert.ok(Math.abs(bytes.readFloatLE(index) - plane[start + offset]!) <= 2e-6, `${label} channel ${channel}, frame ${start + offset}`);
						}
					}
				}
			} finally { await peer.close(); }
		} finally { await rm(root, { recursive: true, force: true }); }
	});
}

for (const { type, initial, change, topology } of [
	{ type: 'audacity-classic-filters', initial: { family: 'chebyshev-i', cutoffHz: 650, order: 5, passbandRippleDb: 4 },
		change: { cutoffHz: 1400, passbandRippleDb: 2 }, topology: { order: 8 } },
	{ type: 'audacity-phaser', initial: { stages: 18, frequency: .8, depth: 212, feedbackPercent: 79, phaseDegrees: 81 },
		change: { frequency: 3.1, feedbackPercent: -36 }, topology: { stages: 24 } },
	{ type: 'audacity-wahwah', initial: { frequency: .4, phaseDegrees: 127, depthPercent: 84, resonance: 6 },
		change: { frequency: 3.5, resonance: 7.2 }, topology: null },
	{ type: 'audacity-bass-treble', initial: { bassDb: 14.8, trebleDb: -11, volumeDb: -5.1 },
		change: { bassDb: 7.2, volumeDb: 4.1 }, topology: null },
	{ type: 'vocoder', initial: { bands: 34, noiseLevel: 29, radarLevel: 15, distance: 18 },
		change: { distance: 34, outputGain: -6, outputMode: 'right-only', radarFrequency: 55 }, topology: null },
	{ type: 'multi-tap-delay', initial: { time: .013, echoGain: -7, echoes: 3, mix: .85 },
		change: { time: .008, echoGain: -5, mix: .62, delayType: 'bouncing-ball' }, topology: { time: .52 } },
	{ type: 'audacity-distortion', initial: { mode: 'even-harmonics', dcBlock: true, parameter1: 37, parameter2: 43 },
		change: { parameter1: 83, parameter2: 71 }, topology: { dcBlock: false } },
	{ type: 'audacity-graphic-eq', initial: { filterLength: 257, interpolation: 'cosine', gains: Array.from({ length: 31 }, (_, index) => index % 5 - 2) },
		change: { interpolation: 'cubic', gains: Array.from({ length: 31 }, (_, index) => 6 - index % 7) }, topology: { filterLength: 255 } },
	{ type: 'audacity-filter-curve-eq', initial: { filterLength: 257, points: [{ frequency: 20, gain: -3 }, { frequency: 1550, gain: 6 }] },
		change: { linearFrequencyScale: true, points: [{ frequency: 20, gain: 1 }, { frequency: 220, gain: -6 }, { frequency: 24_000, gain: 8 }] },
		topology: { filterLength: 255 } },
	{ type: 'deesser', initial: { frequency: 5750, threshold: -45.4, reduction: 16 },
		change: { frequency: 2950, threshold: -30.2, attack: .004 }, topology: null },
	{ type: 'multiband-compressor', initial: { lowCrossover: 280, lowThreshold: -36, midThreshold: -38, highThreshold: -42 },
		change: { lowCrossover: 760, lowGain: 7, highRatio: 11, release: .043 }, topology: null },
	{ type: 'audacity-compressor', initial: { thresholdDb: -31.7, makeupGainDb: 4, attackMs: 1.73, lookaheadMs: 2.783 },
		change: { makeupGainDb: -2, thresholdDb: -28.3, attackMs: 1.3 }, topology: { lookaheadMs: 4.7 } },
	{ type: 'audacity-limiter', initial: { thresholdDb: -25, makeupTargetDb: -18, releaseMs: 17.3, lookaheadMs: 1.732 },
		change: { makeupTargetDb: -9, thresholdDb: -17, releaseMs: 6.2 }, topology: { limitTruePeaks: true } },
	{ type: 'audacity-reverb', initial: { preDelay: 5.3, roomSize: 65, reverberance: 78, wetGainDb: -8 },
		change: { preDelay: 5.298, wetGainDb: 2, dryGainDb: -10, toneLow: 31, stereoWidth: 56, wetOnly: true }, topology: { preDelay: 7.1 } },
] as const) {
	test(`Tracktion retains ${type} state across an ordinary live edit`, async () => {
		const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
		assert.ok(executable);
		if (type === 'audacity-graphic-eq' || type === 'audacity-filter-curve-eq') await initializePffft();
		const width = 2;
		const sampleRate = 48_000;
		const source = { id: 'music', sampleRate, frameCount: 12_071, channelCount: width };
		const project = createSoundscaperProject({ sampleRate, sources: [source],
			tracks: [{ id: 'track', type: 'audio', clipIds: ['clip'], effects: [{ id: 'filter', type, params: initial, enabled: true }] }],
			clips: [{ id: 'clip', sourceId: source.id, durationFrames: source.frameCount, sourceDurationFrames: source.frameCount }] });
		const { edit, media } = buildLegacyTracktionEdit(project);
		const item = media.get(source.id);
		assert.ok(item);
		const input = (type === 'deesser' ? [8113, 832] : [317, 828]).map(frequency => Float32Array.from({ length: source.frameCount }, (_, frame) =>
			frame < 128 ? 0 : Math.round(6000 * Math.sin(2 * Math.PI * frame * frequency / sampleRate)) / 32_768));
		const boundary = 8 * 128;
		const filter = hostedRackProcessor(type, sampleRate, width, initial);
		const hasActivity = type === 'multiband-compressor' || type === 'audacity-compressor' || type === 'audacity-limiter';
		const expected = input.map(() => new Float32Array(3 * boundary));
		const settings = tracktionRackSettings(type, { ...initial, ...change });
		const rackId = tracktionRackEffectId('track', 'track', 'filter');
		const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-audacity-filter-'));
		try {
			const projectDirectory = join(root, 'edit');
			await mkdir(join(projectDirectory, 'media'), { recursive: true });
			await Promise.all([writeFile(join(projectDirectory, item.path), pcm16Fixture(input, sampleRate)),
				writeFile(join(projectDirectory, 'project.tracktionedit'), edit)]);
			const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory: join(root, 'exchange'),
				stateDirectory: join(root, 'state'), mode: 'open' });
			try {
				let ready = await peer.request({ kind: 'prepareHostedOutput', sampleRate });
				for (let attempt = 0; !ready.ready && attempt < 100; attempt++) {
					await setTimeout(20);
					ready = await peer.request({ kind: 'prepareHostedOutput', sampleRate });
				}
				assert.equal(ready.ready, true);
				const activity = { kind: 'readDynamicsAnalysis', rackId } as const;
				if (hasActivity) assert.equal(await peer.request(activity), null);
				await peer.request({ kind: 'play', frame: 0 });
				if (hasActivity) assert.equal(await peer.request(activity), null);
				for (let block = 0; block < 3; block++) {
					if (block === 1) {
						if (topology) await assert.rejects(peer.request({ kind: 'setRackEffectSettings', rackId, effectType: type,
							settings: tracktionRackSettings(type, { ...initial, ...topology }) }), /topology/u);
						assert.equal((await peer.request({ kind: 'setRackEffectSettings', rackId, effectType: type, settings })).playing, true);
						filter.updateParams(change);
					}
					const start = block * boundary;
					const range = (plane: Float32Array) => plane.subarray(start, start + boundary);
					for (let frame = 0; frame < boundary; frame += 128) {
						const quantum = (plane: Float32Array) => range(plane).subarray(frame, frame + 128);
						filter.process(input.map(quantum), expected.map(quantum));
					}
					const { pcm, frames } = await peer.request({ kind: 'readHostedOutput', blocks: 8 });
					assert.equal(frames, boundary);
					const bytes = Buffer.from(pcm, 'base64');
					for (let frame = 0; frame < frames; frame++) for (const [channel, plane] of expected.entries()) {
						const sampleIndex = (Math.floor(frame / 128) * 256 + channel * 128 + frame % 128) * 4;
						const actual = bytes.readFloatLE(sampleIndex);
						assert.ok(Math.abs(actual - plane[start + frame]!) < 2e-6,
							`${type} channel ${channel}, frame ${start + frame}: ${actual} versus ${plane[start + frame]}`);
					}
					if (block === 0 && hasActivity) {
						const reading = await peer.request(activity);
						assert.ok(reading);
						assert.equal(reading.effectType, type);
						assert.equal(reading.sequence, 1);
						assert.ok(reading.frames >= Math.round(sampleRate / 60) && reading.frames <= frames);
						assert.ok(Math.abs(reading.seconds - reading.frames / sampleRate) < 1e-12);
						const delay = 'lookaheadMs' in initial ? Math.trunc(initial.lookaheadMs * sampleRate / 1000) : 0;
						assert.ok(Math.abs(reading.inputPeak - peakPrefix(input, reading.frames - delay)) < 2e-6);
						assert.ok(Math.abs(reading.outputPeak - peakPrefix(expected, reading.frames)) < 2e-6);
						assert.ok(reading.reductionDb < -.2);
					}
				}
				if (type === 'audacity-reverb') {
					await peer.request({ kind: 'seek', frame: 5001 });
					const { pcm, frames } = await peer.request({ kind: 'readHostedOutput', blocks: 8 });
					assert.equal(frames, boundary);
					const bytes = Buffer.from(pcm, 'base64');
					for (let offset = 0; offset < bytes.length; offset += 4) {
						assert.equal(Math.abs(bytes.readFloatLE(offset)), 0, 'A seek clears earlier wet history');
					}
				}
			} finally { await peer.close(); }
		} finally { await rm(root, { recursive: true, force: true }); }
	});
}

function hostedRackProcessor(type: string, sampleRate: number, channelCount: number, params: Readonly<Record<string, unknown>>) {
	const create = type === 'deesser' ? createDeesserProcessor : type === 'multiband-compressor' ? createMultibandCompressorProcessor
		: type === 'vocoder' ? createVocoderProcessor : type === 'multi-tap-delay' ? createStandardDelayProcessor : null;
	if (!create) return createAudacityLiveProcessor(type, sampleRate, params);
	const processor = create({ sampleRate, channelCount, params });
	return { updateParams: processor.updateParams, process(input: Float32Array[], output: Float32Array[]) {
		processor.processBlock(input, output, output[0]!.length);
	} };
}

function peakPrefix(channels: Float32Array[], frames: number): number {
	return Math.max(...channels.flatMap(channel => Array.from(channel.subarray(0, frames), Math.abs)));
}

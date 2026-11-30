/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { createBitcrusherProcessor } from '../../../src/common/editor/first-party-effects/bitcrusher/dsp.js';
import type { MixerEdgeV21, MixerStripV21 } from '../../../src/common/editor/mixer-graph-v21.ts';
import { processParametricEqChannels } from '../../../src/common/editor/parametric-eq/core.js';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';
import type { SoundscaperProject } from '../../../src/soundscaper/editor-project-validation.ts';
import { buildLegacyTracktionEdit } from '../../../src/soundscaper/tracktion-legacy-edit.ts';
import { readTracktionRoutingTrackId, type TracktionCompressor } from '../../../src/soundscaper/tracktion-routing-contract.ts';
import { clickRemovalCases, clickRemovalProject } from './click_removal_fixture.ts';
import { assertFirEqualizerRenders } from './fir_equalizer_fixture.ts';
import { directMainChangeFrame, tracktionDirectMainProject } from './direct_main_fixture.ts';
import { implicitRoutingModes, implicitRoutingProject, implicitRoutingStep } from './implicit_routing_fixture.ts';
import { masterRoutingChangeFrame, tracktionMasterRoutingProject } from './master_routing_fixture.ts';
import { multichannelGateCases, multichannelGateProject } from './multichannel_gate_fixture.ts';
import { audacityDynamicsReference, audacityReverbTailProject, multichannelRackCases, multichannelRackProject } from './multichannel_rack_fixture.ts';
import { assignmentChangeFrame, tracktionParallelAssignmentProject } from './parallel_assignment_fixture.ts';
import { convolutionReverbCases, convolutionReverbProject } from './convolution_reverb_fixture.ts';
import { rackWidthCases, rackWidthProbeFrames, rackWidthProject } from './rack_width_fixture.ts';
import { savedCompressorAutomationProject, savedCompressorReference } from './saved_compressor_fixture.ts';
import { savedLimiterCases, savedLimiterProject } from './saved_limiter_fixture.ts';
import { assertSidechainRender, sidechainProjectEntries } from './sidechain_fixture.ts';
import { implicitSurroundProject, implicitSurroundRoutes, surroundRouteStep, tracktionSurroundProject } from './surround_routing_fixture.ts';
import { pcm16Fixture, waveData, wavFixture } from './wave_fixture.ts';

async function renderLegacyRouting(project: SoundscaperProject, source: Readonly<{ id: string; frameCount: number; channelCount: number }>,
	start: number, end: number, { useLegacyMonoProperty = false, wave = wavFixture(source.frameCount, source.channelCount === 1 ? 1 : 2),
		additionalWaves = new Map<string, Buffer>() } = {}): Promise<Buffer> {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable, 'Build the Tracktion peer first.');
	const { edit, media } = buildLegacyTracktionEdit(project);
	const item = media.get(source.id);
	assert.ok(item);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-assignments-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange');
	const output = join(exchangeDirectory, 'output');
	try {
		await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
		const xml = useLegacyMonoProperty ? edit.replace('soundscaperChannelMap="FF"', 'soundscaperMonoRoute="fold"') : edit;
		if (useLegacyMonoProperty) assert.notEqual(xml, edit);
		await Promise.all([writeFile(join(projectDirectory, item.path), wave), writeFile(join(projectDirectory, 'project.tracktionedit'), xml),
			...[...additionalWaves].map(([id, bytes]) => {
				const item = media.get(id);
				assert.ok(item);
				return writeFile(join(projectDirectory, item.path), bytes);
			})]);
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), mode: 'open' });
		try {
			const asset = 'a'.repeat(32);
			await peer.request({ kind: 'renderPcm', revision: 0, start, end, asset });
			const pcm = waveData(await readFile(join(output, `${asset}.wav`)));
			assert.equal(pcm.length, (end - start) * Math.max(2, project.masterChannels) * 4);
			return pcm;
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
}

async function assertSurroundRender({ project, source, input, before, after }: ReturnType<typeof tracktionSurroundProject>, tolerance = 0) {
	const width = source.channelCount, outputWidth = Math.max(2, project.masterChannels);
	const wave = Buffer.alloc(44 + source.frameCount * width * 2);
	wavFixture(1).copy(wave, 0, 0, 44);
	wave.writeUInt32LE(wave.length - 8, 4);
	wave.writeUInt16LE(width, 22);
	wave.writeUInt32LE(source.sampleRate * width * 2, 28);
	wave.writeUInt16LE(width * 2, 32);
	wave.writeUInt32LE(wave.length - 44, 40);
	for (let frame = 0; frame < source.frameCount; frame++) {
		for (const [channel, value] of input.entries()) wave.writeInt16LE(value * 32_768, 44 + (frame * width + channel) * 2);
	}
	const start = surroundRouteStep - 761, end = surroundRouteStep + 853;
	const pcm = await renderLegacyRouting(project, source, start, end, { wave });
	for (let frame = start; frame < end; frame++) {
		for (const [channel, expected] of (frame < surroundRouteStep ? before : after).entries()) {
			const value = pcm.readFloatLE(((frame - start) * outputWidth + channel) * 4);
			assert.ok(Math.abs(value - expected) <= tolerance, `frame ${frame}, channel ${channel}: ${value} should be ${expected}`);
		}
	}
}

for (const [width, outputWidth] of [[4, 4], [6, 6], [6, 2]] as const) test(`Tracktion renders a ${width}-channel group to ${outputWidth} channels`, async () => {
	await assertSurroundRender(tracktionSurroundProject(width, outputWidth));
});

for (const mode of implicitSurroundRoutes) test(`Tracktion preserves implicit surround conversion through ${mode}`, async () => {
	await assertSurroundRender(implicitSurroundProject(mode), 1e-7);
});

for (const scenario of multichannelRackCases) test(`Tracktion renders the multichannel ${scenario.label} rack`, async () => {
	const { project, source, pcm, expected } = multichannelRackProject(scenario);
	const rendered = await renderLegacyRouting(project, source, 0, source.frameCount, { wave: pcm16Fixture(pcm, source.sampleRate) });
	for (const [channel, plane] of expected.entries()) {
		for (let frame = 0; frame < source.frameCount; frame++) {
			const actual = rendered.readFloatLE((frame * scenario.width + channel) * 4);
			assert.ok(Math.abs(actual - plane[frame]!) < 2e-6, `channel ${channel}, frame ${frame}: ${actual} versus ${plane[frame]}`);
		}
	}
});

for (const scenario of convolutionReverbCases) test(`Tracktion renders convolution Reverb on a ${scenario.label}`, async () => {
	const { project, source, pcm, expected, end } = convolutionReverbProject(scenario);
	const wave = pcm16Fixture(pcm, source.sampleRate);
	const output = await renderLegacyRouting(project, source, 0, end, { wave });
	for (const [channel, reference] of expected.entries()) {
		let worst = 0;
		let at = 0;
		for (const [frame, sample] of reference.entries()) {
			const error = Math.abs(output.readFloatLE((frame * 2 + channel) * 4) - sample);
			if (error > worst) { worst = error; at = frame; }
		}
		assert.ok(worst < 2e-6, `channel ${channel}, frame ${at}: ${output.readFloatLE((at * 2 + channel) * 4)} versus ${reference[at]}`);
	}
});

for (const scenario of clickRemovalCases) test(`Tracktion aligns Audacity Click Removal for ${scenario.label}`, async () => {
	const { project, source, pcm, expected, clicks } = clickRemovalProject(scenario);
	const rendered = await renderLegacyRouting(project, source, 0, source.frameCount, { wave: pcm16Fixture(pcm, source.sampleRate) });
	for (const [channel, plane] of expected.entries()) {
		for (const [frame, sample] of plane.entries()) {
			const actual = rendered.readFloatLE((frame * source.channelCount + channel) * 4);
			assert.ok(Math.abs(actual - sample) < 2e-6, `channel ${channel}, frame ${frame}: ${actual} versus ${sample}`);
		}
		for (const click of clicks) {
			const repaired = Math.abs(plane[click + channel * 23]!);
			if ('threshold' in scenario || 'maximumWidth' in scenario) assert.equal(repaired, .875);
			else assert.ok(repaired < .06);
		}
	}
});

test('Tracktion aligns Audacity FIR EQ in clip, track and master racks', context => assertFirEqualizerRenders(context, renderLegacyRouting));

test('Tracktion renders the Audacity Reverb clip tail after the last source sample', async () => {
	const { project, source, pcm, expected, end } = audacityReverbTailProject(6);
	const output = await renderLegacyRouting(project, source, 0, end, { wave: pcm16Fixture(pcm, source.sampleRate) });
	assert.ok(expected[0]!.subarray(source.frameCount).some(sample => Math.abs(sample) > .004));
	for (const [channel, plane] of expected.entries()) {
		let error = 0;
		for (let frame = source.frameCount; frame < end; frame++) {
			const offset = (frame * source.channelCount + channel) * 4;
			error = Math.max(error, Math.abs(output.readFloatLE(offset) - plane[frame]!));
		}
		assert.ok(error < 2e-6, `channel ${channel}, maximum tail error ${error}`);
	}
});

test('Tracktion compensates fractional Noise Gate lookahead when the entire export fits in one block', async () => {
	const scenario = multichannelRackCases.find(({ label }) => label === 'track independent Noise Gate')!;
	const { project, source, pcm, expected } = multichannelRackProject(scenario);
	const end = 601;
	const rendered = await renderLegacyRouting(project, source, 0, end, { wave: pcm16Fixture(pcm, source.sampleRate) });
	assert.ok(Math.abs(expected[0]![end - 1]!) > .001);
	for (let frame = 0; frame < end; frame++) {
		for (const [channel, plane] of expected.entries()) {
			assert.ok(Math.abs(rendered.readFloatLE((frame * 2 + channel) * 4) - plane[frame]!) < 2e-6);
		}
	}
});

test('Tracktion flushes the true-peak Limiter latency and clip tail through a partial block', async () => {
	const sampleRate = 48_000;
	const frameCount = 1851, end = frameCount + 99;
	const source = { id: 'impulse', sampleRate, channelCount: 2, frameCount };
	const type = 'audacity-limiter';
	const params = { limitTruePeaks: true, lookaheadMs: 16.107, releaseMs: 7.23, thresholdDb: -14, makeupTargetDb: -9 };
	const project = createSoundscaperProject({ sampleRate, sources: [source], tracks: [{ id: 'track', clipIds: ['clip'] }],
		clips: [{ id: 'clip', sourceId: source.id, durationFrames: frameCount, sourceDurationFrames: frameCount,
			effects: [{ id: 'limiter', type, enabled: true, params }] }] });
	const planes = [.75, -.5].map(peak => {
		const plane = new Float32Array(frameCount);
		plane[frameCount - 1] = peak;
		return plane;
	});
	const expected = audacityDynamicsReference(type, params, sampleRate, planes, end);
	assert.ok(Math.abs(expected[0]![frameCount]!) > .005);
	const rendered = await renderLegacyRouting(project, source, 0, end, { wave: pcm16Fixture(planes, sampleRate) });
	for (const [channel, plane] of expected.entries()) for (let frame = 0; frame < end; frame++) {
		const actual = rendered.readFloatLE((frame * 2 + channel) * 4);
		assert.ok(Math.abs(actual - plane[frame]!) < 2e-6, `channel ${channel} frame ${frame}: ${actual} versus ${plane[frame]}`);
	}
});

test('Tracktion aligns an independent Noise Gate with a parallel dry track', async () => {
	const scenario = multichannelRackCases.find(({ label }) => label === 'track independent Noise Gate')!;
	const { project, source, pcm, expected } = multichannelRackProject(scenario);
	const clips = [...project.clips, { ...project.clips[0]!, id: 'dry-clip' }];
	const tracks = [...project.tracks, { ...project.tracks[0]!, id: 'dry', name: 'Dry', effects: [], clipIds: ['dry-clip'], gain: .5 }];
	const edges: MixerEdgeV21[] = [...project.mixer.edges, { id: 'dry-out', kind: 'assignment', source: { kind: 'track', id: 'dry' },
		destination: { kind: 'master' }, position: 'post-fader', level: 1, enabled: true, channelMap: [] }];
	const parallel = createSoundscaperProject({ sampleRate: source.sampleRate, clips, tracks, sources: project.sources, mixer: { ...project.mixer, edges } });
	const end = 12_313;
	const rendered = await renderLegacyRouting(parallel, source, 0, end, { wave: pcm16Fixture(pcm, source.sampleRate) });
	for (let frame = 0; frame < end; frame++) {
		for (const [channel, plane] of expected.entries()) {
			const target = plane[frame]! + .5 * pcm[channel]![frame]!;
			const actual = rendered.readFloatLE((frame * 2 + channel) * 4);
			assert.ok(Math.abs(actual - target) < 2e-6, `channel ${channel}, frame ${frame}: ${actual} versus ${target}`);
		}
	}
});

test('Tracktion flushes a clip Noise Gate through the last delayed sample and aligns a dry clip', async () => {
	const sampleRate = 48_000;
	const source = { id: 'programme', sampleRate, channelCount: 2, frameCount: 4801 };
	const wetEnd = 1503, dryStart = 3727, dryEnd = 6020;
	const project = createSoundscaperProject({ sampleRate, sources: [source],
		clips: [{ id: 'wet', sourceId: source.id, durationFrames: wetEnd, sourceDurationFrames: wetEnd,
			effects: [{ id: 'gate', type: 'noise-gate', enabled: true, params: { lookahead: .02381, rangeDb: 0 } }] },
		{ id: 'dry', sourceId: source.id, timelineStartFrame: dryStart, durationFrames: dryEnd - dryStart,
			sourceDurationFrames: dryEnd - dryStart }],
		tracks: [{ id: 'track', type: 'audio', clipIds: ['wet', 'dry'] }],
	});
	const planes = [.125, -.25].map(sample => new Float32Array(source.frameCount).fill(sample));
	const rendered = await renderLegacyRouting(project, source, 0, dryEnd + 500, { wave: pcm16Fixture(planes, sampleRate) });
	for (let frame = 0; frame < dryEnd + 500; frame++) {
		const audible = frame < wetEnd || (frame >= dryStart && frame < dryEnd);
		for (const [channel, plane] of planes.entries()) {
			const actual = rendered.readFloatLE((frame * 2 + channel) * 4);
			const expected = audible ? plane[0]! : 0;
			assert.ok(Math.abs(actual - expected) < 2e-6, `channel ${channel}, frame ${frame}: ${actual} versus ${expected}`);
		}
	}
});

test('Tracktion Parametric EQ renders a clip filter release after its last source sample', async () => {
	const sampleRate = 48_000;
	const frameCount = 2303;
	const end = frameCount + 7201;
	const source = { id: 'impulse', sampleRate, channelCount: 2, frameCount };
	const params = { outputGain: 0, bands: [{ id: 'resonance', type: 'peaking', enabled: true, frequency: 97, gain: 24, q: 29, slope: 12 }] };
	const project = createSoundscaperProject({ sampleRate, sources: [source],
		clips: [{ id: 'clip', sourceId: source.id, durationFrames: frameCount, sourceDurationFrames: frameCount,
			effects: [{ id: 'eq', type: 'eq', enabled: true, params }] }],
		tracks: [{ id: 'track', type: 'audio', clipIds: ['clip'] }],
	});
	const left = new Float32Array(end), right = new Float32Array(end);
	left[frameCount - 31] = .75;
	const [expected] = processParametricEqChannels([left, right], sampleRate, params) as Float32Array[];
	assert.ok(expected);
	assert.ok(expected.subarray(frameCount + 100, end).some(sample => Math.abs(sample) > .001));
	const rendered = await renderLegacyRouting(project, source, 0, end, { wave: pcm16Fixture(
		[left.subarray(0, frameCount), right.subarray(0, frameCount)], sampleRate) });
	for (let frame = 0; frame < end; frame++) {
		assert.ok(Math.abs(rendered.readFloatLE(frame * 8) - expected[frame]!) < 2e-6, `frame ${frame}`);
		assert.equal(rendered.readFloatLE(frame * 8 + 4), 0);
	}
});

test('Tracktion starts Bitcrusher dither and decimation at a non-block-aligned render start', async () => {
	const scenario = multichannelRackCases.find(({ label }) => label === 'group Bitcrusher');
	assert.ok(scenario);
	const { project, source, pcm } = multichannelRackProject(scenario);
	const start = 10_007, end = 15_314;
	const input = pcm.map(plane => plane.subarray(start, end));
	const expected = input.map(plane => new Float32Array(plane.length));
	createBitcrusherProcessor({ params: scenario.params, sampleRate: source.sampleRate, channelCount: scenario.width })
		.processBlock(input, expected, end - start);
	const rendered = await renderLegacyRouting(project, source, start, end, { wave: pcm16Fixture(pcm, source.sampleRate) });
	for (const [channel, plane] of expected.entries()) {
		for (let frame = 0; frame < plane.length; frame++) {
			const actual = rendered.readFloatLE((frame * scenario.width + channel) * 4);
			assert.ok(Math.abs(actual - plane[frame]!) < 2e-6, `channel ${channel}, frame ${frame}: ${actual} versus ${plane[frame]}`);
		}
	}
});

test('Tracktion renders a long Audacity Echo clip repeat beyond the source and the Feedback Delay limit', async () => {
	const sampleRate = 48_000, frames = 4096, pulse = 3072, lag = 288_091;
	const source = { id: 'source', sampleRate, frameCount: frames, channelCount: 2 };
	const project = createSoundscaperProject({ sources: [source], sampleRate,
		tracks: [{ id: 'track', type: 'audio', clipIds: ['clip'] }],
		clips: [{ id: 'clip', sourceId: source.id, durationFrames: frames, sourceDurationFrames: frames,
			effects: [{ id: 'echo', type: 'audacity-echo', enabled: true, params: { delaySeconds: (lag + .75) / sampleRate, decay: .625 } }] }],
	});
	const input = [new Float32Array(frames), new Float32Array(frames)];
	input[0]![pulse] = .25;
	input[1]![pulse] = -.125;
	const rendered = await renderLegacyRouting(project, source, 0, pulse + lag + 2, { wave: pcm16Fixture(input, sampleRate) });
	for (const [frame, left, right] of [[pulse, .25, -.125], [pulse + lag - 1, 0, 0],
		[pulse + lag, .15625, -.078125], [pulse + lag + 1, 0, 0]] as const) {
		assert.ok(Math.abs(rendered.readFloatLE(frame * 8) - left) < 2e-6, `left at ${frame}`);
		assert.ok(Math.abs(rendered.readFloatLE(frame * 8 + 4) - right) < 2e-6, `right at ${frame}`);
	}
});

test('Tracktion renders the saved Compressor soft knee and keeps anti-phase stereo linked', async () => {
	const sampleRate = 48_000;
	const source = { id: 'source', sampleRate, frameCount: 48_000, channelCount: 2 };
	const project = createSoundscaperProject({ sampleRate, sources: [source],
		clips: [{ id: 'clip', sourceId: source.id, durationFrames: source.frameCount }],
		tracks: [{ id: 'programme', clipIds: ['clip'], effects: [{ id: 'compressor', type: 'compressor', enabled: true, params: {} }] }],
	});
	const input = Float32Array.from({ length: source.frameCount }, (_, frame) => {
		if (frame < 500) return 0;
		const peak = frame < 12_000 || frame >= 24_000 ? .125 : .75;
		return frame % 32 < 16 ? peak : -peak;
	});
	const wave = pcm16Fixture([input, input.map(value => -value)], sampleRate);
	const output = await renderLegacyRouting(project, source, 0, source.frameCount, { wave });
	// The original Chromium/WebKit DynamicsCompressorNode has 288 frames of delay at 48 kHz.
	assert.equal(output.readFloatLE(499 * 8), 0);
	assert.notEqual(output.readFloatLE(500 * 8), 0);
	for (const [frame, expected] of [[800, .03991221], [4096, .11191739], [10240, .15792681], [12321, .70560008],
		[18432, .70454955], [24321, .11902332], [27648, .14547449], [44032, .1617858]] as const) {
		const offset = (frame - 288) * 8;
		assert.ok(Math.abs(output.readFloatLE(offset) - expected) < 2e-5, `left at ${frame}: ${output.readFloatLE(offset)}`);
		assert.ok(Math.abs(output.readFloatLE(offset + 4) + expected) < 2e-5, `right at ${frame}`);
	}
});

test('Tracktion renders the saved Compressor at its original control clock with all five authored curves', async () => {
	const { project, source, pcm } = savedCompressorAutomationProject();
	const output = await renderLegacyRouting(project, source, 0, source.frameCount, { wave: pcm16Fixture(pcm, source.sampleRate) });
	for (const [frame, expected] of savedCompressorReference) {
		assert.ok(Math.abs(output.readFloatLE(frame * 8) - expected) < 2e-5, `left at ${frame}: ${output.readFloatLE(frame * 8)}`);
		assert.ok(Math.abs(output.readFloatLE(frame * 8 + 4) + .5 * expected) < 2e-5, `right at ${frame}: ${output.readFloatLE(frame * 8 + 4)}`);
	}
});

for (const [scope, sampleRate, first, last] of [['clip', 44_100, .13200712, .34859034], ['master', 192_000, .05702616, .13375323]] as const) {
	test(`Tracktion compensates the saved Compressor on the ${scope} at ${sampleRate} Hz`, async () => {
		const frameCount = 3329;
		const source = { id: 'mono', sampleRate, frameCount, channelCount: 1 };
		const params = { threshold: 0, knee: 0, ratio: 1 };
		const effect = { id: 'compressor', type: 'compressor', enabled: true, params };
		const project = createSoundscaperProject({ sampleRate, sources: [source], masterChannels: 1,
			tracks: [{ id: 'programme', clipIds: ['clip'] }],
			clips: [{ id: 'clip', sourceId: source.id, durationFrames: frameCount, effects: scope === 'clip' ? [effect] : [] }],
			master: { effects: scope === 'master' ? [effect] : [] },
		});
		const dry = new Float32Array(frameCount);
		dry[2104] = .25;
		dry[frameCount - 1] = .5;
		const wave = pcm16Fixture([dry], sampleRate);
		const output = await renderLegacyRouting(project, source, 0, frameCount, { wave });
		const dryProject = createSoundscaperProject({ ...project, master: { ...project.master, effects: [] },
			clips: project.clips.map(clip => ({ ...clip, effects: [] })) });
		const baseline = await renderLegacyRouting(dryProject, source, 0, frameCount, { wave });
		for (let frame = 0; frame < frameCount; frame++) {
			// The original node's output at each impulse, scaled by the surrounding mono routing.
			const expected = baseline.readFloatLE(frame * 8) * (frame === 2104 ? first / .25 : last / .5);
			assert.ok(Math.abs(output.readFloatLE(frame * 8) - expected) < 2e-6, `${scope} at ${frame}: ${output.readFloatLE(frame * 8)}`);
		}
	});
}

for (const scenario of savedLimiterCases) test(`Tracktion renders the saved Limiter on the ${scenario.label}`, async () => {
	const { project, source, pcm, expected, keySource, keyPcm } = savedLimiterProject(scenario);
	const additionalWaves = keyPcm.length ? new Map([[keySource.id, pcm16Fixture(keyPcm, source.sampleRate)]]) : new Map();
	const rendered = await renderLegacyRouting(project, source, 0, source.frameCount, { wave: pcm16Fixture(pcm, source.sampleRate), additionalWaves });
	for (const [channel, plane] of expected.entries()) for (let frame = 0; frame < source.frameCount; frame++) {
		const actual = rendered.readFloatLE((frame * expected.length + channel) * 4);
		assert.ok(Math.abs(actual - plane[frame]!) < 2e-6, `channel ${channel}, frame ${frame}: ${actual} versus ${plane[frame]}`);
	}
});

for (const mode of multichannelGateCases) test(`Tracktion renders a multichannel Gate with ${mode}`, async () => {
	const { project, source, pcm, takes, expected } = multichannelGateProject(mode);
	const additionalWaves = new Map(takes.slice(1).map(take => [take.source.id, pcm16Fixture(take.pcm, source.sampleRate)]));
	const rendered = await renderLegacyRouting(project, source, 0, source.frameCount, { wave: pcm16Fixture(pcm, source.sampleRate), additionalWaves });
	for (const [channel, plane] of expected.entries()) {
		for (let frame = 0; frame < source.frameCount; frame++) {
			const actual = rendered.readFloatLE((frame * expected.length + channel) * 4);
			assert.ok(Math.abs(actual - plane[frame]!) < 2e-6, `channel ${channel}, frame ${frame}: ${actual} versus ${plane[frame]}`);
		}
	}
});

for (const { label, options, before, after } of [
	{ label: 'with stereo assignments', options: {}, before: [.029296875, -.0146484375], after: [.03515625, -.017578125] },
	{ label: 'with muted pre-fader taps', options: { mutedPreFader: true }, before: [.0185546875, -.00927734375], after: [.0185546875, -.00927734375] },
	{ label: 'with custom channel maps', options: { customMaps: true }, before: [-.0087890625, .005859375], after: [-.0087890625, .01171875] },
] as const) test(`Tracktion combines parallel assignments before each destination fader ${label}`, async () => {
	const { project, source } = tracktionParallelAssignmentProject(options);
	const start = assignmentChangeFrame - 1_303, end = assignmentChangeFrame + 1_271;
	const pcm = await renderLegacyRouting(project, source, start, end);
	for (let frame = start; frame < end; frame += 1) {
		const offset = (frame - start) * 8;
		const [left, right] = frame < assignmentChangeFrame ? before : after;
		assert.ok(Math.abs(pcm.readFloatLE(offset) - left) < 1e-7, `left at ${frame}: ${pcm.readFloatLE(offset)}`);
		assert.ok(Math.abs(pcm.readFloatLE(offset + 4) - right) < 1e-7, `right at ${frame}: ${pcm.readFloatLE(offset + 4)}`);
	}
});

for (const scenario of ['pre-fader', 'post-fader', 'mono bus', 'saved mono bus'] as const) test(`Tracktion maps mono input through a ${scenario} route`, async () => {
	const source = { id: 'tone', sampleRate: 48_000, channelCount: 1, frameCount: 12_000 };
	const preFader = scenario === 'pre-fader';
	const monoBus = scenario === 'mono bus' || scenario === 'saved mono bus';
	const bus = { kind: 'mixer-node', id: 'mono-bus' } as const;
	const master = { kind: 'master' } as const;
	const base = createSoundscaperProject({ sampleRate: 48_000, sources: [source],
		tracks: [{ id: 'voice', type: 'audio', pan: 1, mute: preFader, clipIds: ['clip'] }],
		clips: [{ id: 'clip', sourceId: source.id, durationFrames: source.frameCount }] });
	const group: MixerStripV21 = { id: bus.id, name: 'Mono bus', gain: 1, pan: -1, channelCount: 1,
		color: '#405060', mute: false, solo: false, collapsed: false, effectsActive: true, effects: [] };
	const busOut: MixerEdgeV21 = { id: 'bus-master', kind: 'assignment', source: bus, destination: master,
		position: 'post-fader', level: 1, enabled: true, channelMap: [0, 0] };
	const project = createSoundscaperProject({ ...base, mixer: { ...base.mixer,
		groups: monoBus ? [group] : [],
		edges: [...base.mixer.edges.map(edge => edge.source.kind === 'track' ? {
			...edge, destination: monoBus ? bus : master, position: preFader ? 'pre-fader' as const : 'post-fader' as const,
			channelMap: monoBus ? [0] : preFader ? [-1, 0] : [0, 0],
		} : edge), ...(monoBus ? [busOut] : [])],
	} });
	const pcm = await renderLegacyRouting(project, source, 1_024, 3_072, { useLegacyMonoProperty: scenario === 'saved mono bus' });
	const expected = monoBus ? [.0625, 0] : [0, .125];
	for (const channel of [0, 1]) {
		assert.ok(Math.abs(pcm.readFloatLE(4_096 + channel * 4) - expected[channel]!) < 1e-7, `channel ${channel}: ${pcm.readFloatLE(4_096 + channel * 4)}`);
	}
});

for (const mode of implicitRoutingModes) test(`Tracktion preserves implicit channel widths for ${mode}`, async () => {
	const { project, source, delivery } = implicitRoutingProject(mode);
	const start = implicitRoutingStep - 1_103, end = implicitRoutingStep + 1_271;
	const pcm = await renderLegacyRouting(project, source, start, end);
	for (let frame = start; frame < end; frame += 1) {
		const offset = (frame - start) * 8;
		const level = frame < implicitRoutingStep ? 1 : .5;
		for (const channel of [0, 1]) {
			const value = pcm.readFloatLE(offset + channel * 4);
			const expected = (delivery[channel] ?? delivery[0]!) * level;
			assert.ok(Math.abs(value - expected) < 1e-7, `frame ${frame}, channel ${channel}: ${value} instead of ${expected}`);
		}
	}
});

for (const scenario of rackWidthCases) test(`Tracktion adapts the ${scenario.effect} rack on a ${scenario.route} route`, async () => {
	const { project, source, samples } = rackWidthProject(scenario);
	const wave = wavFixture(source.frameCount, samples.length === 1 ? 1 : 2);
	for (let frame = 0; frame < source.frameCount; frame++) {
		for (const [channel, sample] of samples.entries()) {
			wave.writeInt16LE(sample * 32_768, 44 + (frame * samples.length + channel) * 2);
		}
	}
	const [first, last] = rackWidthProbeFrames;
	const start = first - 512, end = last + 512;
	const pcm = await renderLegacyRouting(project, source, start, end, { wave });
	for (const [index, frame] of rackWidthProbeFrames.entries()) {
		for (const [channel, expected] of (index === 0 ? scenario.before : scenario.after).entries()) {
			const value = pcm.readFloatLE((frame - start) * 8 + channel * 4);
			assert.ok(Math.abs(value - expected) < .000002, `frame ${frame}, channel ${channel}: ${value} instead of ${expected}`);
		}
	}
});

for (const scenario of ['parallel to master', 'master muted', 'direct only']) test(`Tracktion preserves direct Main routes ${scenario}`, async () => {
	const { project, source } = tracktionDirectMainProject({
		muteMaster: scenario === 'master muted', directOnly: scenario === 'direct only',
	});
	const start = directMainChangeFrame - 1_317, end = directMainChangeFrame + 1_273;
	const pcm = await renderLegacyRouting(project, source, start, end);
	for (let frame = start; frame < end; frame += 1) {
		const offset = (frame - start) * 8;
		const direct = frame < directMainChangeFrame ? .25 : .75;
		const left = -.0625 * direct + (scenario === 'parallel to master' ? -.015625 : 0);
		const right = .125 * direct - (scenario === 'parallel to master' ? 0 : .0078125);
		assert.ok(Math.abs(pcm.readFloatLE(offset) - left) < 1e-7, `left at ${frame}: ${pcm.readFloatLE(offset)}`);
		assert.ok(Math.abs(pcm.readFloatLE(offset + 4) - right) < 1e-7, `right at ${frame}: ${pcm.readFloatLE(offset + 4)}`);
	}
});

for (const { label, viaBuses, auxiliaryMasterInput } of [
	{ label: 'to Main', viaBuses: false, auxiliaryMasterInput: false },
	{ label: 'through buses', viaBuses: true, auxiliaryMasterInput: false },
	{ label: 'through buses from an auxiliary Master input', viaBuses: true, auxiliaryMasterInput: true },
]) for (const muteMaster of [false, true]) {
	test(`Tracktion routes Master taps ${label} ${muteMaster ? 'with Master muted' : 'in parallel'}`, async () => {
		const { project, source } = tracktionMasterRoutingProject({ muteMaster, viaBuses, auxiliaryMasterInput });
		const start = masterRoutingChangeFrame - 1_327, end = masterRoutingChangeFrame + 1_281;
		const pcm = await renderLegacyRouting(project, source, start, end);
		for (let frame = start; frame < end; frame += 1) {
			const offset = (frame - start) * 8;
			const direct = frame < masterRoutingChangeFrame ? .25 : .75;
			const left = .0625 * direct - (muteMaster ? 0 : .03125);
			const right = -.125 * direct + (muteMaster ? 0 : .0078125) - (auxiliaryMasterInput ? .015625 : 0);
			assert.ok(Math.abs(pcm.readFloatLE(offset) - left) < 1e-7, `left at ${frame}: ${pcm.readFloatLE(offset)}`);
			assert.ok(Math.abs(pcm.readFloatLE(offset + 4) - right) < 1e-7, `right at ${frame}: ${pcm.readFloatLE(offset + 4)}`);
		}
	});
}

test('Tracktion authors a group output and a compressor keyed by a detector track', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable, 'Build the Tracktion peer first.');
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-routing-'));
	const projectDirectory = join(root, 'Edit');
	const exchangeDirectory = join(root, 'exchange');
	const output = join(exchangeDirectory, 'output');
	const open = () => launchTracktionPeer({ executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), mode: 'open' });
	const program = '10';
	const detector = '20';
	const compressor: TracktionCompressor = { detectorTrackId: detector, thresholdDb: -20, slope: 0.1, attackMs: 3, releaseMs: 30, enabled: true };
	let group: `${bigint}`;
	try {
		await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
		await Promise.all(Object.entries(sidechainProjectEntries(false)).map(([path, data]) => writeFile(join(projectDirectory, path), data)));
		const peer = open();
		async function render(target: ReturnType<typeof open>, revision: number, asset: string): Promise<Buffer> {
			await target.request({ kind: 'render', revision, asset });
			return waveData(await readFile(join(output, `${asset}.wav`)));
		}
		try {
			const muted = await peer.request({ kind: 'setTrackOutput', trackId: detector, revision: 0, output: 'none' });
			const keyed = await peer.request({ kind: 'setTrackCompressor', trackId: program, revision: muted.revision, compressor });
			assert.deepEqual(keyed.history, { canUndo: true, canRedo: false });
			// Tracktion's default wires sum the two detector channels into its mono trigger.
			assertSidechainRender(await render(peer, keyed.revision, 'a1'.repeat(16)), 389);
			await assert.rejects(peer.request({ kind: 'setTrackOutput', trackId: program, revision: keyed.revision, output: detector }), /cycle/u);
			await assert.rejects(peer.request({ kind: 'setTrackCompressor', trackId: detector, revision: keyed.revision,
				compressor: { ...compressor, detectorTrackId: program } }), /cycle/u);
			const added = await peer.request({ kind: 'addTrack', revision: keyed.revision, name: 'Group' });
			assert.ok(added.itemId);
			group = readTracktionRoutingTrackId(added.itemId);
			const fader = await peer.request({ kind: 'setTrackMix', trackId: group, revision: added.revision, gainDb: -6, pan: 0, muted: false, solo: false });
			const routed = await peer.request({ kind: 'setTrackOutput', trackId: program, revision: fader.revision, output: group });
			const undone = await peer.request({ kind: 'undo', revision: routed.revision });
			assertSidechainRender(await render(peer, undone.revision, 'a2'.repeat(16)), 389);
			const redone = await peer.request({ kind: 'redo', revision: undone.revision });
			const attenuated = await render(peer, redone.revision, 'a3'.repeat(16));
			assert.ok(Math.abs(attenuated.readInt16LE(8_000 * 4) - 1026) <= 1);
			assert.ok(Math.abs(attenuated.readInt16LE(24_000 * 4) - 195) <= 1);
			await peer.request({ kind: 'save', revision: redone.revision });
		} finally { await peer.close(); }
		const reopened = open();
		try {
			const routing = await reopened.request({ kind: 'trackRouting', trackId: program, revision: 0 });
			assert.equal(routing.output, group);
			assert.equal(routing.compressor?.detectorTrackId, detector);
			assert.equal((await reopened.request({ kind: 'trackRouting', trackId: detector, revision: 0 })).output, 'none');
			const pcm = await render(reopened, 0, 'a4'.repeat(16));
			assert.ok(Math.abs(pcm.readInt16LE(24_000 * 4) - 195) <= 1);
			const removed = await reopened.request({ kind: 'setTrackCompressor', trackId: program, revision: 0, compressor: null });
			assert.equal((await reopened.request({ kind: 'trackRouting', trackId: program, revision: removed.revision })).compressor, null);
			const dry = await render(reopened, removed.revision, 'a5'.repeat(16));
			assert.ok(Math.abs(dry.readInt16LE(24_000 * 4) - 1026) <= 1);
			const undone = await reopened.request({ kind: 'undo', revision: removed.revision });
			const restored = await render(reopened, undone.revision, 'a6'.repeat(16));
			assert.ok(Math.abs(restored.readInt16LE(24_000 * 4) - 195) <= 1);
		} finally { await reopened.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

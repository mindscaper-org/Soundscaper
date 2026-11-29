/* SPDX-License-Identifier: AGPL-3.0-only */

import { createAudacityLiveProcessor } from '../../../src/common/editor/audacity-effects/live.js';
import { audacityBrowserReverbTailFrames } from '../../../src/common/editor/audacity-effects/reverb-parameters.ts';
import { createBitcrusherProcessor } from '../../../src/common/editor/first-party-effects/bitcrusher/dsp.js';
import { createDeesserProcessor } from '../../../src/common/editor/first-party-effects/deesser/dsp.ts';
import { createHumRemovalProcessor } from '../../../src/common/editor/first-party-effects/hum-removal/dsp.ts';
import { createMultibandCompressorProcessor } from '../../../src/common/editor/first-party-effects/multiband-compressor/dsp.ts';
import { createStandardFilterProcessor } from '../../../src/common/editor/first-party-effects/standard/filters-dsp.ts';
import { createNoiseGateProcessor } from '../../../src/common/editor/first-party-effects/standard/noise-gate-dsp.ts';
import { createTremoloProcessor } from '../../../src/common/editor/first-party-effects/standard/tremolo-dsp.ts';
import { processParametricEqChannels } from '../../../src/common/editor/parametric-eq/core.js';
import type { MixerEdgeV21, MixerStripV21 } from '../../../src/common/editor/mixer-graph-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../../../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';

const defaultSampleRate = 48_000;
const frameCount = 72_000;
const delayFrames = 816;
const delay = { time: delayFrames / defaultSampleRate, mix: .6, feedback: .38 };
const noiseGate = { threshold: -21, rangeDb: -42, attack: .014, hold: .021, release: .073, lookahead: .013781,
	gateFrequency: 1201, stereoLink: 'linked' };
const bassTreble = { bassDb: 8.5, trebleDb: -11.7, volumeDb: -3.2 };
const distortion = { thresholdDb: -19.3, noiseFloorDb: -59.5, parameter1: 66.5, parameter2: 73.4, repeats: 3 };
const deesser = { frequency: 5130, threshold: -37.4, reduction: 12.7, attack: .0013, release: .053 };
const multiband = { lowCrossover: 253, highCrossover: 3670, lowThreshold: -28, lowRatio: 3, lowGain: 3,
	midThreshold: -30, midRatio: 2, midGain: -2, highThreshold: -27, highRatio: 7, highGain: 4, attack: .012, release: .073 };
const compressor = { thresholdDb: -21.5, makeupGainDb: 3.4, kneeWidthDb: 8.3, ratio: 6.2,
	lookaheadMs: 13.87, attackMs: 3.1, releaseMs: 27.2 };
const limiter = { thresholdDb: -10.4, makeupTargetDb: -4.7, kneeWidthDb: 3.4, lookaheadMs: 2.763, releaseMs: 9.8 };
const reverb = { roomSize: 68.7, preDelay: 37.193, reverberance: 71.2, damping: 92, toneLow: 34, toneHigh: 53,
	wetGainDb: -3.1, dryGainDb: -6.2, stereoWidth: 36, wetOnly: false };
const hum = { frequency: 60.3, harmonics: 5, bandwidth: 3.1, reduction: 27.3 };
const eq = { outputGain: -3.6, bands: [
	{ id: 'low-cut', enabled: true, type: 'highpass', frequency: 89, gain: 0, q: .8, slope: 48 },
	{ id: 'bell', enabled: true, type: 'peaking', frequency: 1105, gain: -12, q: 1.19, slope: 12 },
	{ id: 'low-shelf', enabled: true, type: 'lowshelf', frequency: 389, gain: 6.2, q: 1, slope: 12 },
	{ id: 'notch', enabled: true, type: 'notch', frequency: 1903, gain: 0, q: 3.7, slope: 12 },
	{ id: 'high-shelf', enabled: true, type: 'highshelf', frequency: 9102, gain: -6, q: 1, slope: 12 },
	{ id: 'high-cut', enabled: true, type: 'lowpass', frequency: 6501, gain: 0, q: .5, slope: 36 },
	{ id: 'bypassed', enabled: false, type: 'peaking', frequency: 500, gain: 14.5, q: 16, slope: 12 },
] };
const maximumEq = { ...eq, bands: [...eq.bands, ...eq.bands.slice(0, 5).map(band =>
	({ ...band, id: band.id + '-additional', frequency: band.frequency * 1.13, gain: band.gain * -.4 }))] };
export const multichannelRackCases = [
	{ label: 'clip high-pass', scope: 'clip', type: 'highpass-filter', params: { frequency: 910, rolloff: 48 }, input: 6, width: 6 },
	{ label: 'stereo Master low-pass', scope: 'master', type: 'lowpass-filter', params: { frequency: 810, rolloff: 6 }, input: 6, width: 2 },
	{ label: 'wide group notch', scope: 'group', type: 'notch-filter', params: { frequency: 1234, q: 3 }, input: 4, width: 6 },
	{ label: 'wide group delay', scope: 'group', type: 'delay', params: delay, input: 4, width: 6 },
	{ label: 'clip delay', scope: 'clip', type: 'delay', params: delay, input: 6, width: 6 },
	{ label: 'wide Master shelf', scope: 'master', type: 'shelf-filter', params: { frequency: 950, gain: -12, filterType: 'high' }, input: 6, width: 6 },
	{ label: '32-channel Master delay', scope: 'master', type: 'delay', params: delay, input: 32, width: 32 },
	{ label: 'clip Bitcrusher', scope: 'clip', type: 'bitcrusher', params: { bitDepth: 5, downsampling: 9.5, mix: 73, dither: 'shaped', interpolation: 'cubic' }, input: 6, width: 6 },
	{ label: 'track Bitcrusher', scope: 'track', type: 'bitcrusher', params: { bitDepth: 3, downsampling: 10, mix: 100, dither: 'none', interpolation: 'sample-hold' }, input: 2, width: 2 },
	{ label: 'group Bitcrusher', scope: 'group', type: 'bitcrusher', params: { bitDepth: 7, downsampling: 13.25, mix: 90, dither: 'rectangular', interpolation: 'linear' }, input: 6, width: 6 },
	{ label: 'narrowing Master Bitcrusher', scope: 'master', type: 'bitcrusher', params: { bitDepth: 8, downsampling: 4.5, mix: 64, dither: 'triangular-highpass', interpolation: 'smooth' }, input: 6, width: 2 },
	{ label: '32-channel Master Bitcrusher', scope: 'master', type: 'bitcrusher', params: { bitDepth: 12, downsampling: 2.75, mix: 83, dither: 'triangular', interpolation: 'sample-hold' }, input: 32, width: 32 },
	{ label: 'clip Tremolo', scope: 'clip', type: 'tremolo', params: { waveform: 'square', phase: -37, depth: 86, frequency: 11.35 }, input: 6, width: 6 },
	{ label: 'track Tremolo', scope: 'track', type: 'tremolo', params: { waveform: 'sine', phase: -140, depth: 64, frequency: 4 }, input: 2, width: 2 },
	{ label: 'group Tremolo', scope: 'group', type: 'tremolo', params: { waveform: 'triangle', phase: 80, depth: 50, frequency: 16 }, input: 6, width: 6 },
	{ label: 'narrowing Master Tremolo', scope: 'master', type: 'tremolo', params: { waveform: 'sawtooth', phase: 42, depth: 72, frequency: 6.25 }, input: 6, width: 2 },
	{ label: '32-channel Master Tremolo', scope: 'master', type: 'tremolo', params: { waveform: 'inverse-sawtooth', phase: 144, depth: 93, frequency: 88.125 }, input: 32, width: 32 },
	{ label: 'clip Audacity Echo', scope: 'clip', type: 'audacity-echo', params: { delaySeconds: 1816.75 / defaultSampleRate, decay: .72 }, input: 6, width: 6 },
	{ label: 'narrowing Master Audacity Echo', scope: 'master', type: 'audacity-echo', params: { delaySeconds: 2017.75 / defaultSampleRate, decay: .96 }, input: 6, width: 2 },
	{ label: '32-channel Master Audacity Echo', scope: 'master', type: 'audacity-echo', params: { delaySeconds: 1027.75 / defaultSampleRate, decay: .71 }, input: 32, width: 32 },
	{ label: 'offset clip Tremolo', scope: 'clip', type: 'tremolo', params: { waveform: 'sine', phase: 36, depth: 100, frequency: 9.1 }, input: 6, width: 6 },
	{ label: 'clip Parametric EQ', scope: 'clip', type: 'eq', params: eq, input: 6, width: 6 },
	{ label: 'track Parametric EQ', scope: 'track', type: 'eq', params: eq, input: 2, width: 2 },
	{ label: 'wide group Parametric EQ', scope: 'group', type: 'eq', params: eq, input: 4, width: 6 },
	{ label: 'narrowing Master Parametric EQ', scope: 'master', type: 'eq', params: eq, input: 6, width: 2 },
	{ label: '32-channel Master Parametric EQ', scope: 'master', type: 'eq', params: maximumEq, input: 32, width: 32 },
	{ label: 'clip Noise Gate with lookahead', scope: 'clip', type: 'noise-gate', params: noiseGate, input: 6, width: 6 },
	{ label: 'track independent Noise Gate', scope: 'track', type: 'noise-gate',
		params: { ...noiseGate, stereoLink: 'independent', lookahead: .0081, gateFrequency: 0 }, input: 2, width: 2 },
	{ label: 'wide group Noise Gate', scope: 'group', type: 'noise-gate',
		params: { ...noiseGate, lookahead: 0, rangeDb: -100 }, input: 4, width: 6 },
	{ label: '32-channel Master Noise Gate', scope: 'master', type: 'noise-gate',
		params: { ...noiseGate, lookahead: .05759, gateFrequency: 0 }, input: 32, width: 32 },
	{ label: 'clip Bass and Treble', scope: 'clip', type: 'audacity-bass-treble', params: bassTreble, input: 6, width: 6 },
	{ label: 'track Bass and Treble', scope: 'track', type: 'audacity-bass-treble',
		params: { bassDb: -15.5, trebleDb: 12.1, volumeDb: 1.3 }, input: 2, width: 2 },
	{ label: 'wide group Bass and Treble', scope: 'group', type: 'audacity-bass-treble', params: bassTreble, input: 4, width: 6 },
	{ label: '32-channel Master Bass and Treble', scope: 'master', type: 'audacity-bass-treble',
		params: { bassDb: 2.7, trebleDb: 13.3, volumeDb: -.2 }, input: 32, width: 32 },
	{ label: 'clip Classic Filters Butterworth', scope: 'clip', type: 'audacity-classic-filters',
		params: { family: 'butterworth', direction: 'lowpass', cutoffHz: 1789, order: 10 }, input: 6, width: 6 },
	{ label: 'wide group Classic Filters Chebyshev I', scope: 'group', type: 'audacity-classic-filters',
		params: { family: 'chebyshev-i', direction: 'lowpass', cutoffHz: 1205, order: 7, passbandRippleDb: 3.2 }, input: 4, width: 6 },
	{ label: '32-channel Master Classic Filters Chebyshev II', scope: 'master', type: 'audacity-classic-filters',
		params: { family: 'chebyshev-ii', direction: 'highpass', cutoffHz: 415, order: 9, stopbandAttenuationDb: 73.4 }, input: 32, width: 32 },
	{ label: 'track Classic Filters Chebyshev I high-pass', scope: 'track', type: 'audacity-classic-filters',
		params: { family: 'chebyshev-i', direction: 'highpass', cutoffHz: 600, order: 8, passbandRippleDb: 1.8 }, input: 2, width: 2 },
	{ label: 'track Classic Filters Chebyshev II low-pass', scope: 'track', type: 'audacity-classic-filters',
		params: { family: 'chebyshev-ii', direction: 'lowpass', cutoffHz: 1100, order: 4, stopbandAttenuationDb: 28.2 }, input: 2, width: 2 },
	{ label: 'track near-Nyquist Classic Filters', scope: 'track', type: 'audacity-classic-filters',
		params: { family: 'butterworth', direction: 'highpass', cutoffHz: 23_999, order: 1 }, input: 2, width: 2 },
	{ label: 'clip Phaser', scope: 'clip', type: 'audacity-phaser',
		params: { stages: 12, dryWet: 171, frequency: .715, phaseDegrees: 24.9, depth: 142, feedbackPercent: -44, outputGainDb: -2.6 },
		input: 6, width: 6 },
	{ label: '32-channel Master Phaser', scope: 'master', type: 'audacity-phaser',
		params: { stages: 24, dryWet: 201, frequency: 1.825, phaseDegrees: 198.9, depth: 229, feedbackPercent: 63, outputGainDb: -4.8 },
		input: 32, width: 32 },
	{ label: 'clip Wahwah', scope: 'clip', type: 'audacity-wahwah',
		params: { frequency: 2.35, phaseDegrees: 49.2, depthPercent: 53, resonance: 3.3, frequencyOffsetPercent: 23, outputGainDb: -6.1 },
		input: 6, width: 6 },
	{ label: 'wide group Wahwah', scope: 'group', type: 'audacity-wahwah',
		params: { frequency: .11, phaseDegrees: 90.5, depthPercent: 95, resonance: 9.1, frequencyOffsetPercent: 9, outputGainDb: -6.3 },
		input: 4, width: 6 },
	{ label: 'clip Distortion with DC block', scope: 'clip', type: 'audacity-distortion',
		params: { ...distortion, mode: 'soft-clipping', dcBlock: true }, input: 6, width: 6 },
	{ label: 'wide group Distortion cubic', scope: 'group', type: 'audacity-distortion',
		params: { ...distortion, mode: 'cubic' }, input: 4, width: 6 },
	{ label: '32-channel Master Distortion rectifier', scope: 'master', type: 'audacity-distortion',
		params: { ...distortion, mode: 'rectifier', dcBlock: true }, input: 32, width: 32 },
	...['hard-clipping', 'soft-overdrive', 'medium-overdrive', 'hard-overdrive', 'even-harmonics',
		'expand-compress', 'leveller', 'hard-limiter'].map(mode => ({
		label: `track Distortion ${mode}`, scope: 'track' as const, type: 'audacity-distortion' as const,
		params: { ...distortion, mode }, input: 2, width: 2,
	})),
	{ label: 'clip De-esser', scope: 'clip', type: 'deesser', params: deesser, input: 6, width: 6 },
	{ label: 'stereo Master De-esser', scope: 'master', type: 'deesser',
		params: { ...deesser, frequency: 16_000 }, input: 6, width: 2 },
	{ label: '32-channel Master De-esser', scope: 'master', type: 'deesser', params: deesser, input: 32, width: 32 },
	{ label: '8 kHz track De-esser above Nyquist', scope: 'track', type: 'deesser', sampleRate: 8000,
		params: { ...deesser, frequency: 16_000 }, input: 2, width: 2 },
	{ label: 'clip Multiband Compressor', scope: 'clip', type: 'multiband-compressor', params: multiband, input: 6, width: 6 },
	{ label: 'wide group Multiband Compressor', scope: 'group', type: 'multiband-compressor', params: multiband, input: 4, width: 6 },
	{ label: '32-channel Master Multiband Compressor', scope: 'master', type: 'multiband-compressor',
		params: { ...multiband, lowRatio: 1, midRatio: 1, highRatio: 1, lowGain: 0, midGain: 0, highGain: 0 }, input: 32, width: 32 },
	{ label: '8 kHz track Multiband Compressor near Nyquist', scope: 'track', type: 'multiband-compressor', sampleRate: 8000,
		params: { ...multiband, highCrossover: 3999 }, input: 2, width: 2 },
	{ label: 'clip Audacity Compressor', scope: 'clip', type: 'audacity-compressor', params: compressor, input: 6, width: 6 },
	{ label: '32-channel Master Audacity Compressor', scope: 'master', type: 'audacity-compressor',
		params: { ...compressor, lookaheadMs: 1000 }, input: 32, width: 32 },
	{ label: '8 kHz group Audacity Compressor without lookahead', scope: 'group', type: 'audacity-compressor', sampleRate: 8000,
		params: { ...compressor, lookaheadMs: 0 }, input: 2, width: 2 },
	{ label: 'wide group Audacity Limiter', scope: 'group', type: 'audacity-limiter', params: limiter, input: 4, width: 6 },
	{ label: 'clip Audacity Limiter with true peak', scope: 'clip', type: 'audacity-limiter',
		params: { ...limiter, limitTruePeaks: true }, input: 6, width: 6 },
	{ label: '44.1 kHz track Audacity Limiter with true peak', scope: 'track', type: 'audacity-limiter', sampleRate: 44_100,
		params: { ...limiter, limitTruePeaks: true, lookaheadMs: 7.237 }, input: 2, width: 2 },
	{ label: 'clip Audacity Reverb', scope: 'clip', type: 'audacity-reverb', params: reverb, input: 6, width: 6 },
	{ label: 'wide group Audacity Reverb', scope: 'group', type: 'audacity-reverb',
		params: { ...reverb, preDelay: 0, wetOnly: true }, input: 4, width: 6 },
	{ label: 'narrowing Master Audacity Reverb', scope: 'master', type: 'audacity-reverb', sampleRate: 44_100,
		params: { ...reverb, toneHigh: 18, stereoWidth: 0 }, input: 6, width: 2 },
	{ label: '32-channel 192 kHz Master Audacity Reverb', scope: 'master', type: 'audacity-reverb', sampleRate: 192_000,
		params: { ...reverb, preDelay: 200, stereoWidth: 100, wetOnly: true }, input: 32, width: 32 },
	{ label: 'clip Hum removal', scope: 'clip', type: 'hum-removal', params: hum, input: 6, width: 6 },
	{ label: '8 kHz track Hum removal with harmonics above Nyquist', scope: 'track', type: 'hum-removal', sampleRate: 8000,
		params: { frequency: 400, harmonics: 32, bandwidth: 19.5, reduction: 60 }, input: 2, width: 2 },
	{ label: '32-channel 96 kHz Master Hum removal', scope: 'master', type: 'hum-removal', sampleRate: 96_000,
		params: { ...hum, harmonics: 32, frequency: 50, reduction: 36 }, input: 32, width: 32 },
] as const;

export function multichannelRackProject(scenario: typeof multichannelRackCases[number], active = true) {
	const sampleRate = 'sampleRate' in scenario ? scenario.sampleRate : defaultSampleRate;
	const source = createAudioSource({ id: 'programme', sampleRate, channelCount: scenario.input, frameCount });
	const effect = { id: 'rack', type: scenario.type, params: scenario.params, enabled: true };
	const offset = scenario.label === 'offset clip Tremolo' ? 7417 : 0;
	const clip = createAudioClip({ id: 'clip', sourceId: source.id, timelineStartFrame: offset, durationFrames: frameCount - offset,
		effects: active && scenario.scope === 'clip' ? [effect] : [] });
	const voice = createAudioTrack({ id: 'voice', name: 'Voice', clipIds: [clip.id],
		effects: active && scenario.scope === 'track' ? [effect] : [] }, sampleRate);
	const master = { kind: 'master' } as const;
	const group = { kind: 'mixer-node', id: 'rack-group' } as const;
	const base = createSoundscaperProject({ id: `wide-rack-${multichannelRackCases.indexOf(scenario)}`, sampleRate,
		masterChannels: scenario.width, sources: [source], clips: [clip], tracks: [voice] });
	const hasBus = scenario.scope === 'group';
	const strip: MixerStripV21 = { id: group.id, name: 'Programme bus', gain: 1, pan: 0, mute: false, solo: false, collapsed: false,
		effectsActive: true, effects: active && hasBus ? [effect] : [], channelCount: scenario.width, color: '#43536d' };
	const edges: MixerEdgeV21[] = [
		{ id: 'voice-out', kind: 'assignment', source: { kind: 'track', id: voice.id }, destination: hasBus ? group : master,
			position: 'post-fader', level: 1, enabled: true, channelMap: [] },
		...base.mixer.edges.filter(edge => edge.source.kind === 'master'),
	];
	if (hasBus) edges.push({ id: 'bus-out', kind: 'assignment', source: group, destination: master,
		position: 'post-fader', level: 1, enabled: true, channelMap: [] });
	const project = createSoundscaperProject({ ...base, mixer: { ...base.mixer, groups: hasBus ? [strip] : [], edges },
		master: { ...base.master, effects: active && scenario.scope === 'master' ? [effect] : [] } });
	const pcm = Array.from({ length: scenario.input }, (_, channel) => Float32Array.from({ length: frameCount }, (_, frame) => {
		const localFrame = frame - 544 - channel * 13;
		if (localFrame < 0 || localFrame >= 35_000 || (channel === 3 && scenario.type !== 'delay')) return 0;
		if (scenario.type === 'hum-removal') {
			const angle = 2 * Math.PI * localFrame / sampleRate;
			return Math.round(6500 * Math.sin(scenario.params.frequency * (channel % 3 + 1) * angle)
				+ 2800 * Math.sin((517 + channel * 3) * angle)) / 32_768;
		}
		if (scenario.type === 'deesser' || scenario.type === 'multiband-compressor') {
			const sibilance = localFrame % 8500 < 4200 ? (channel === 0 ? 14_000 : 2200) : 0;
			const at = 2 * Math.PI * localFrame / sampleRate;
			return Math.round(4608 * Math.sin((143 + channel * 7) * at)
				+ 2600 * Math.sin((1055 + channel * 43) * at) + sibilance * Math.sin((7209 + channel * 451) * at)) / 32_768;
		}
		if (scenario.type === 'audacity-compressor' || scenario.type === 'audacity-limiter') {
			const level = (localFrame % 3607 < 2301 ? 24_500 : 2980) / (channel === 0 ? 1 : 3);
			const phase = channel * .127 + localFrame * (scenario.type === 'audacity-limiter' ? .39 : 2523 / sampleRate);
			return Math.round(level * Math.sin(2 * Math.PI * phase)) / 32_768;
		}
		const level = scenario.type === 'audacity-distortion' ? 22_937
			: scenario.type === 'noise-gate' && (channel % 2 !== 0 || (localFrame >= 12_000 && localFrame < 19_951)) ? 570 : 4608;
		const frequency = scenario.label === 'track near-Nyquist Classic Filters' ? 23_999 : 517 + channel * 277;
		return Math.round(level * Math.sin(2 * Math.PI * frequency * localFrame / sampleRate)) / 32_768;
	}));
	const input = Array.from({ length: scenario.width }, (_, index) => {
		const plane = pcm[index];
		if (!plane) return new Float32Array(frameCount);
		if (!offset) return plane;
		const placed = new Float32Array(frameCount);
		placed.set(plane.subarray(0, frameCount - offset), offset);
		return placed;
	});
	const expected = input.map(() => new Float32Array(frameCount));
	if (scenario.type === 'delay') {
		const mapped = hasBus ? [input[0]!, input[1]!, input[4]!, input[5]!, input[2]!, input[3]!] : input;
		for (const [channel, plane] of mapped.entries()) {
			const history = new Float32Array(frameCount);
			for (let frame = 0; frame < frameCount; frame++) {
				const feedback = history[frame - delayFrames] ?? 0;
				expected[channel]![frame] = plane[frame]! * (1 - delay.mix) + feedback * delay.mix;
				history[frame] = plane[frame]! + feedback * delay.feedback;
			}
		}
	} else if (scenario.type === 'audacity-echo') {
		const lag = Math.floor(scenario.params.delaySeconds * sampleRate);
		for (const [channel, plane] of input.entries()) {
			const output = expected[channel]!;
			for (let frame = 0; frame < frameCount; frame++) {
				output[frame] = plane[frame]! + (output[frame - lag] ?? 0) * scenario.params.decay;
			}
		}
	} else if (scenario.type === 'tremolo') {
		createTremoloProcessor({ params: scenario.params, sampleRate, channelCount: scenario.width })
			.processBlock(input, expected, frameCount);
	} else if (scenario.type === 'bitcrusher') {
		createBitcrusherProcessor({ params: scenario.params, sampleRate, channelCount: scenario.width })
			.processBlock(input, expected, frameCount);
	} else if (scenario.type === 'hum-removal') {
		createHumRemovalProcessor({ params: scenario.params, sampleRate, channelCount: scenario.width })
			.processBlock(input, expected, frameCount);
	} else if (scenario.type === 'deesser' || scenario.type === 'multiband-compressor') {
		const create = scenario.type === 'deesser' ? createDeesserProcessor : createMultibandCompressorProcessor;
		create({ params: scenario.params, sampleRate, channelCount: scenario.width }).processBlock(input, expected, frameCount);
	} else if (scenario.type === 'noise-gate') {
		const gate = createNoiseGateProcessor({ params: scenario.params, sampleRate, channelCount: scenario.width });
		const length = frameCount + gate.latencyFrames;
		const delayed = input.map(plane => {
			const padded = new Float32Array(length);
			padded.set(plane);
			return padded;
		});
		const output = delayed.map(() => new Float32Array(length));
		gate.processBlock(delayed, output, length);
		return { project, source, pcm, expected: output.map(plane => plane.slice(gate.latencyFrames)) };
	} else if (scenario.type === 'audacity-bass-treble' || scenario.type === 'audacity-classic-filters'
		|| scenario.type === 'audacity-wahwah' || scenario.type === 'audacity-phaser' || scenario.type === 'audacity-distortion'
		|| scenario.type === 'audacity-reverb') {
		createAudacityLiveProcessor(scenario.type, sampleRate, scenario.params).process(input, expected);
	} else if (scenario.type === 'audacity-compressor' || scenario.type === 'audacity-limiter') {
		return { project, source, pcm, expected: audacityDynamicsReference(scenario.type, scenario.params, sampleRate, input, frameCount) };
	} else if (scenario.type === 'eq') {
		const routed = hasBus ? [input[0]!, input[1]!, input[4]!, input[5]!, input[2]!, input[3]!]
			: scenario.label === 'narrowing Master Parametric EQ' ? input.map((plane, index) => plane.map((sample, frame) =>
				sample + Math.SQRT1_2 * (pcm[2]![frame]! + pcm[4 + index]![frame]!))) : input;
		const equalized: Float32Array<ArrayBuffer>[] = processParametricEqChannels(routed, sampleRate, scenario.params);
		return { project, source, pcm, expected: equalized };
	} else {
		createStandardFilterProcessor({ type: scenario.type, params: scenario.params, sampleRate, channelCount: scenario.width })
			.processBlock(input, expected, frameCount);
	}
	return { project, source, pcm, expected };
}

export function audacityDynamicsReference(type: 'audacity-compressor' | 'audacity-limiter', params: Readonly<Record<string, unknown>>,
	sampleRate: number, input: readonly Float32Array[], frameCount: number): Float32Array[] {
	const processor = createAudacityLiveProcessor(type, sampleRate, params);
	const expected = input.map(() => new Float32Array(frameCount));
	const block = input.map(() => new Float32Array(128));
	const output = input.map(() => new Float32Array(128));
	const extent = frameCount + processor.latencyFrames;
	for (let offset = 0; offset < extent; offset += 128) {
		for (const [channel, buffer] of block.entries()) {
			buffer.fill(0);
			buffer.set(input[channel]!.subarray(offset, offset + 128));
		}
		processor.process(block, output);
		const start = Math.max(0, processor.latencyFrames - offset);
		const end = Math.min(128, extent - offset);
		for (const [channel, plane] of output.entries()) {
			if (end > start) expected[channel]!.set(plane.subarray(start, end), offset + start - processor.latencyFrames);
		}
	}
	return expected;
}

export function audacityReverbTailProject(channelCount = 2) {
	const sampleRate = 48_000, frameCount = 22_137;
	const source = createAudioSource({ id: 'impulse', sampleRate, frameCount, channelCount });
	const params = { ...reverb, preDelay: 72.37, stereoWidth: 47, wetOnly: true };
	const effect = { id: 'room', type: 'audacity-reverb', enabled: true, params };
	const clip = createAudioClip({ id: 'clip', sourceId: source.id, durationFrames: frameCount, effects: [effect] });
	const track = createAudioTrack({ id: 'voice', name: 'Voice', clipIds: [clip.id] });
	const project = createSoundscaperProject({ sampleRate, masterChannels: channelCount, sources: [source], clips: [clip], tracks: [track] });
	const end = frameCount + Math.min(sampleRate * 10, audacityBrowserReverbTailFrames(sampleRate, params));
	const input = Array.from({ length: channelCount }, (_, channel) => {
		const plane = new Float32Array(end);
		plane[931 + channel * 71] = (19 + channel) / 64;
		plane[frameCount - 2 - channel * 11] = -(13 + channel) / 64;
		return plane;
	});
	const expected = input.map(() => new Float32Array(end));
	createAudacityLiveProcessor('audacity-reverb', sampleRate, params).process(input, expected);
	return { project, source, pcm: input.map(plane => plane.subarray(0, frameCount)), expected, end };
}

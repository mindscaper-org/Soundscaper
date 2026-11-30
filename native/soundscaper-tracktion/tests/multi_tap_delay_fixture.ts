/* SPDX-License-Identifier: AGPL-3.0-only */

import { createStandardDelayProcessor } from '../../../src/common/editor/first-party-effects/standard/delay-dsp.ts';
import { createAudioSource } from '../../../src/common/editor/project-media-factory.ts';
import type { StaffPadWasmRuntime } from '../../../src/common/editor/staffpad/runtime.js';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';

export const multiTapDelayCases = [
	{ label: 'regular stereo track', scope: 'track', width: 2, sampleRate: 48_000, tail: 4_000,
		params: { delayType: 'regular', time: .01101, echoes: 7, echoGain: -5.7, mix: .72, pitchShift: 0 } },
	{ label: 'bouncing six-channel clip', scope: 'clip', width: 6, sampleRate: 96_000, tail: 5_800,
		params: { delayType: 'bouncing-ball', time: .0137, echoes: 7, echoGain: -1.13, mix: .64, pitchShift: 0 } },
	{ label: 'reverse bouncing mono track', scope: 'track', width: 1, sampleRate: 44_100, tail: 2_800,
		params: { delayType: 'reverse-bouncing-ball', time: .01443, echoes: 7, echoGain: -2.5, mix: 1, pitchShift: 0 } },
	{ label: 'pitched stereo track', scope: 'track', width: 2, sampleRate: 48_000, tail: 13_100,
		params: { delayType: 'reverse-bouncing-ball', time: .082, echoes: 2, echoGain: -8, mix: .72, pitchShift: -1.5 } },
	{ label: 'pitched mono clip', scope: 'clip', width: 1, sampleRate: 8_000, tail: 4_117,
		params: { delayType: 'regular', time: .077, echoes: 2, echoGain: -7, mix: .85, pitchShift: 2 } },
] as const;

export function multiTapDelayProject({ scope, width, sampleRate, params, tail }: (typeof multiTapDelayCases)[number],
	staffPadRuntime?: StaffPadWasmRuntime, firstEchoOnly = false) {
	const source = createAudioSource({ id: 'programme', sampleRate, channelCount: width, frameCount: 13_071 });
	const end = source.frameCount + tail;
	const input = Array.from({ length: width }, (_, channel) => Float32Array.from({ length: source.frameCount }, (_, frame) => {
		if (frame < 480) return 0;
		const angle = 2 * Math.PI * frame / sampleRate;
		const sample = .123 * Math.sin(angle * (217 + channel * 57)) + .137 * Math.cos(angle * (381 + channel * 37));
		return Math.round(sample * 32768) / 32768;
	}));
	const settings = firstEchoOnly ? { ...params, time: params.time / 2, echoes: 1 } : params;
	const effect = { id: 'taps', type: 'multi-tap-delay', params: settings, enabled: true };
	const project = createSoundscaperProject({ sampleRate, masterChannels: Math.max(2, width), sources: [source],
		clips: [{ id: 'clip', sourceId: source.id, durationFrames: source.frameCount, effects: scope === 'clip' ? [effect] : [] }],
		tracks: [{ id: 'track', name: 'Voice', clipIds: ['clip'], pan: width === 1 ? -1 : 0, effects: scope === 'track' ? [effect] : [] }],
	});
	const processor = createStandardDelayProcessor({ sampleRate, channelCount: width, params: settings, staffPadRuntime });
	const count = end + processor.latencyFrames;
	const renderInput = input.map(plane => { const padded = new Float32Array(count); padded.set(plane); return padded; });
	const output = input.map(() => new Float32Array(count));
	try { processor.processBlock(renderInput, output, count); }
	finally { processor.dispose(); }
	const expected = output.map(plane => plane.subarray(processor.latencyFrames));
	if (width === 1) expected.push(new Float32Array(end));
	return { project, source, expected, end, pcm: input, latency: processor.latencyFrames };
}

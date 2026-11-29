/* SPDX-License-Identifier: AGPL-3.0-only */

import { createAudacityLiveProcessor } from '../../../src/common/editor/audacity-effects/live.js';
import { createAudioSource } from '../../../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';

export const clickRemovalCases = [
	{ label: 'stereo track', scope: 'track', width: 2, frames: 20_451 },
	{ label: 'six-channel clip', scope: 'clip', width: 6, frames: 20_451 },
	{ label: 'sub-block export', scope: 'track', width: 2, frames: 233 },
	{ label: 'zero-threshold bypass', scope: 'track', width: 2, frames: 20_451, threshold: 0 },
	{ label: 'zero-width bypass', scope: 'track', width: 2, frames: 20_451, maximumWidth: 0 },
] as const;

export function clickRemovalProject(scenario: typeof clickRemovalCases[number]) {
	const { scope, width, frames } = scenario;
	const sampleRate = 48_000;
	const source = createAudioSource({ id: 'click-source', sampleRate, channelCount: width, frameCount: frames });
	const params = { threshold: 'threshold' in scenario ? scenario.threshold : 47, maximumWidth: 'maximumWidth' in scenario ? scenario.maximumWidth : 30 };
	const effect = { id: 'repair', type: 'audacity-click-removal', enabled: true, params };
	const project = createSoundscaperProject({ sampleRate, masterChannels: width, sources: [source],
		clips: [{ id: 'clip', sourceId: source.id, durationFrames: frames, effects: scope === 'clip' ? [effect] : [] }],
		tracks: [{ id: 'track', clipIds: ['clip'], effects: scope === 'track' ? [effect] : [] }],
	});
	const processor = createAudacityLiveProcessor('audacity-click-removal', sampleRate, params);
	const latency = processor.latencyFrames;
	const clicks = [5_000, 8_991, 13_271, 20_231].filter(frame => frame < frames);
	const input = Array.from({ length: width }, (_, channel) => {
		const plane = new Float32Array(frames + latency);
		for (let frame = frames < 512 ? 17 : 700; frame < frames; frame++) {
			const sample = .052 * Math.sin(2 * Math.PI * (440 + 81 * channel) * frame / sampleRate);
			plane[frame] = Math.round(sample * 32_768) / 32_768;
		}
		for (const frame of clicks) plane[frame + channel * 23] = .875;
		return plane;
	});
	const output = input.map(plane => new Float32Array(plane.length));
	for (let start = 0; start < frames + latency; start += 321) {
		const end = Math.min(start + 321, frames + latency);
		processor.process(input.map(plane => plane.subarray(start, end)), output.map(plane => plane.subarray(start, end)));
	}
	return { project, source, pcm: input.map(plane => plane.subarray(0, frames)), expected: output.map(plane => plane.subarray(latency)), clicks };
}

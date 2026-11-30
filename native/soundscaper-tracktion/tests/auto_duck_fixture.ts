/* SPDX-License-Identifier: AGPL-3.0-only */

import { AutoDuckLiveProcessor } from '../../../src/common/editor/audacity-effects/live-dynamics-processors.js';
import { createAudioSource } from '../../../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';

export function autoDuckProject(explicitDetector = true, scope: 'track' | 'clip' = 'track', clipStart = 0) {
	const sampleRate = 48_000;
	const frames = 19_009;
	const programme = createAudioSource({ id: 'programme', sampleRate, channelCount: 2, frameCount: frames });
	const detector = createAudioSource({ id: 'key', sampleRate, channelCount: 2, frameCount: frames });
	const params = { duckAmountDb: -12, thresholdDb: -24, maximumPause: .013,
		outerFadeDown: .007, outerFadeUp: .004, innerFadeDown: .003, innerFadeUp: .009 };
	const effect = { id: 'duck', type: 'audacity-auto-duck', enabled: true, params, context: { controlTrackId: detector.id } };
	const base = createSoundscaperProject({ sampleRate, sources: [programme, detector],
		clips: [{ id: programme.id, sourceId: programme.id, timelineStartFrame: clipStart, durationFrames: frames - clipStart,
			sourceStartFrame: clipStart ? 480 : 0, sourceDurationFrames: frames - clipStart,
			effects: scope === 'clip' ? [effect] : [] }, { id: detector.id, sourceId: detector.id, durationFrames: frames }],
		tracks: [{ id: programme.id, clipIds: [programme.id], effects: scope === 'track' ? [effect] : [] },
			{ id: detector.id, clipIds: [detector.id], mute: true, effects: scope === 'clip'
				? [{ id: 'attenuate-key', type: 'audacity-bass-treble', enabled: true, params: { volumeDb: -30 } }] : [] }],
	});
	const project = explicitDetector ? createSoundscaperProject({ ...base, mixer: { ...base.mixer,
		edges: [...base.mixer.edges, { id: 'detector', kind: 'sidechain', source: { kind: 'track', id: detector.id },
			destination: { kind: 'effect-sidechain', strip: { kind: 'track', id: programme.id }, effectId: effect.id },
			position: 'pre-fader', level: 1, enabled: true, channelMap: [0, 1] }],
	} }) : base;
	const processor = new AutoDuckLiveProcessor(sampleRate, params);
	const latency = processor.latencyFrames;
	const programmePcm = [.375, -.25].map(amplitude => new Float32Array(frames).fill(amplitude, 480));
	const input = programmePcm.map(plane => {
		const timeline = new Float32Array(frames + latency);
		const sourceStart = clipStart ? 480 : 0;
		timeline.set(plane.subarray(sourceStart, sourceStart + frames - clipStart), clipStart);
		return timeline;
	});
	const key = [new Float32Array(frames + latency), new Float32Array(frames + latency).fill(.625, 0, frames)];
	for (const [start, end] of [[3_478, 6_351], [6_622, 9_638], [13_001, 17_477]]) key[0]!.fill(.5, start, end);
	const output = input.map(plane => new Float32Array(plane.length));
	for (let start = 0; start < frames + latency; start += 317) {
		const end = Math.min(start + 317, frames + latency);
		const active = (plane: Float32Array) => plane.subarray(start, end);
		processor.process(input.map(active), output.map(active), key.map(active));
	}
	return { project, effect, frames, latency, expected: output.map(plane => plane.subarray(latency)), takes: [
		{ source: programme, pcm: programmePcm },
		{ source: detector, pcm: key.map(plane => plane.subarray(0, frames)) },
	] };
}

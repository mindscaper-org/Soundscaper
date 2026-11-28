/* SPDX-License-Identifier: AGPL-3.0-only */

import { createAudioClip, createAudioSource, createAudioTrack } from '../../../src/common/editor/project-media-factory.ts';
import { createDefaultMixerGraphV21, type MixerEdgePositionV21 } from '../../../src/common/editor/mixer-graph-v21.ts';
import { exportScapeProject } from '../../../src/common/editor/scape-project.js';
import { createProjectStore } from '../../../src/common/editor/storage.js';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';

export async function legacySoundscaperArchive({ effect = false, bus = false, aux, automation, selection, durationFrames, title = 'Previous Mix' }: {
	readonly effect?: boolean;
	readonly bus?: boolean;
	readonly aux?: MixerEdgePositionV21;
	readonly automation?: 'hold' | 'linear';
	readonly selection?: Readonly<{ startFrame: number; endFrame: number }>;
	readonly durationFrames?: number;
	readonly title?: string;
} = {}): Promise<Blob> {
	const frames = durationFrames ?? (automation ? 48_000 : 128);
	const chunkFrames = Math.min(frames, 48_000);
	const clipStart = automation ? 0 : 64;
	const clipDuration = automation ? frames : 64;
	const source = createAudioSource({ id: 'pcm', name: 'Stereo source', storageKey: 'pcm', sampleRate: 48_000,
		channelCount: 2, chunkFrames, frameCount: frames });
	const project = createSoundscaperProject({
		title, sources: [source],
		...(selection && { selection: { ...selection, trackIds: ['one'], clipIds: [] } }),
		...(effect ? { master: { effects: [{ id: 'effect', type: 'audacity-invert', enabled: true, params: {} }] } } : {}),
		...(bus ? { mixer: drumBus() } : aux ? { mixer: auxBus(aux) } : {}),
		...(automation ? { automationLanes: [{
			id: 'gain-lane', address: { kind: 'strip', strip: { kind: 'track', id: 'one' }, parameterId: 'gain' },
			timebase: 'absolute-samples', points: [{ id: 'gain-start', position: 0, value: 0.5 },
				{ id: 'gain-step', position: 24_000, value: 0.25 }], segments: [{ kind: automation }],
		}, {
			id: 'pan-lane', address: { kind: 'strip', strip: { kind: 'track', id: 'two' }, parameterId: 'pan' },
			timebase: 'absolute-samples', points: [{ id: 'pan-left', position: 0, value: -0.5 },
				{ id: 'pan-right', position: 24_000, value: 0.5 }], segments: [{ kind: 'linear' }],
		}] } : {}),
		tracks: [createAudioTrack({ id: 'one', name: 'Drums & keys', gain: 0.5, clipIds: ['first'] }),
			createAudioTrack({ id: 'two', name: 'Second track', mute: true, clipIds: ['second'] })],
		clips: [createAudioClip({ id: 'first', title: '<Lead>', sourceId: source.id, timelineStartFrame: clipStart,
			sourceStartFrame: automation ? 0 : 24, sourceDurationFrames: clipDuration, durationFrames: clipDuration }),
		createAudioClip({ id: 'second', title: 'Muted take', sourceId: source.id, timelineStartFrame: clipStart,
			sourceStartFrame: 0, sourceDurationFrames: clipDuration, durationFrames: clipDuration })],
	});
	const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: `tracktion-legacy-${crypto.randomUUID()}` });
	try {
		const writer = await store.beginSourceWrite(source.id, { name: source.name, mimeType: 'audio/wav',
			sampleRate: source.sampleRate, channelCount: source.channelCount, chunkFrames });
		for (let offset = 0; offset < frames; offset += chunkFrames) {
			const length = Math.min(chunkFrames, frames - offset);
			const left = automation ? new Float32Array(length).fill(0.25)
				: Float32Array.from({ length }, (_, frame) => (offset + frame) / 256);
			await writer.write([left, new Float32Array(length).fill(-0.5)]);
		}
		await writer.commit();
		const { blob } = await exportScapeProject(project, store);
		if (!blob) throw new Error('Could not export the legacy Soundscaper project fixture.');
		return blob;
	} finally { await store.close(); }
}

function auxBus(position: MixerEdgePositionV21) {
	const defaults = createDefaultMixerGraphV21([{ id: 'one' }, { id: 'two' }]);
	return {
		...defaults,
		sends: [{ id: 'parallel', name: 'Parallel return', color: '#405060', gain: 0.5, pan: 0, mute: false, solo: false,
			collapsed: false, effectsActive: true, effects: [], channelCount: 2 }],
		edges: [
			...defaults.edges,
			{ id: 'send', kind: 'send', source: { kind: 'track', id: 'one' }, destination: { kind: 'mixer-node', id: 'parallel' },
				position, level: 0.5, enabled: true, channelMap: [0, 1] },
			{ id: 'return', kind: 'assignment', source: { kind: 'mixer-node', id: 'parallel' }, destination: { kind: 'master' },
				position: 'post-fader', level: 1, enabled: true, channelMap: [0, 1] },
		],
	};
}

function drumBus() {
	const defaults = createDefaultMixerGraphV21([{ id: 'one' }, { id: 'two' }]);
	return {
		...defaults,
		groups: [{ id: 'music', name: 'Music bus', color: '#405060', gain: 0.5, pan: 0, mute: false, solo: false,
			collapsed: false, effectsActive: true, effects: [], channelCount: 2 }],
		edges: [
			...defaults.edges.map((edge) => edge.source.kind === 'track'
				? { ...edge, destination: { kind: 'mixer-node', id: 'music' } } : edge),
			{ id: 'music-to-master', kind: 'assignment', source: { kind: 'mixer-node', id: 'music' },
				destination: { kind: 'master' }, position: 'post-fader', level: 1, enabled: true, channelMap: [0, 1] },
		],
	};
}

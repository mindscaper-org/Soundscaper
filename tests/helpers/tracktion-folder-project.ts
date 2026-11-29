/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { reconcileFolderMixerGraphV21 } from '../../src/common/editor/folder-mixer-graph-v21.ts';
import { createDefaultMixerGraphV21, type MixerEdgeV21 } from '../../src/common/editor/mixer-graph-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../../src/common/editor/project-media-factory.ts';
import { exportScapeProject } from '../../src/common/editor/scape-project.js';
import { createProjectStore } from '../../src/common/editor/storage.js';
import { createSoundscaperProject } from '../../src/soundscaper/editor-project.ts';

export const folderMixFrames = 36_000;
const voices = [
	{ id: 'voice', name: 'Voice', amplitude: .25, parentFolderId: 'dialogue' },
	{ id: 'ambience', name: 'Ambience', amplitude: .125, parentFolderId: 'room' },
	{ id: 'music', name: 'Music', amplitude: .0625, parentFolderId: null },
] as const;

export function tracktionFolderProject({ mute = false, solo = false } = {}) {
	const sources = voices.map(({ id }) => createAudioSource({
		id: `source-${id}`, sampleRate: 48_000, frameCount: folderMixFrames, channelCount: 2,
	}));
	const mixer = createDefaultMixerGraphV21(voices);
	const bus = { id: 'aux', name: 'Aux', color: '#4f87c8', channelCount: 2, gain: 1, pan: 0,
		mute: false, solo: false, effectsActive: true, effects: [], collapsed: false };
	const edges: MixerEdgeV21[] = [...mixer.edges, {
		id: 'ambience-prefader', kind: 'send', source: { kind: 'track', id: 'ambience' },
		destination: { kind: 'mixer-node', id: 'aux' }, position: 'pre-fader', enabled: true, level: .5, channelMap: [],
	}, {
		id: 'aux-out', kind: 'assignment', source: { kind: 'mixer-node', id: 'aux' },
		destination: { kind: 'master' }, position: 'post-fader', enabled: true, level: 1, channelMap: [],
	}];
	const arrangement = { masterChannels: 2,
		tracks: voices.map(({ id, name }) => createAudioTrack({ id, name, clipIds: [`clip-${id}`] })),
		trackFolders: [{ id: 'dialogue', name: 'Dialogue', mute }, { id: 'room', name: 'Room', solo }],
		primarySequenceId: 'main',
		sequences: [{ id: 'main', trackNodes: [
			{ kind: 'folder', id: 'dialogue', parentFolderId: null },
			{ kind: 'track', id: 'voice', parentFolderId: 'dialogue' },
			{ kind: 'folder', id: 'room', parentFolderId: 'dialogue' },
			{ kind: 'track', id: 'ambience', parentFolderId: 'room' },
			{ kind: 'track', id: 'music', parentFolderId: null },
		] }],
	};
	const routed = reconcileFolderMixerGraphV21(arrangement, { ...mixer,
		groups: arrangement.trackFolders.map(({ id, name }) => ({ ...bus, id, name, gain: .5 })), sends: [bus], edges,
	});
	return createSoundscaperProject({ id: 'tracktion-folders', title: 'Nested folders', sampleRate: 48_000, sources, ...arrangement,
		clips: voices.map(({ id, name }) => createAudioClip({ id: `clip-${id}`, title: name, sourceId: `source-${id}`,
			durationFrames: folderMixFrames, sourceDurationFrames: folderMixFrames })),
		mixer: routed,
		automationLanes: [{ id: 'nested-mute', address: { kind: 'strip', strip: { kind: 'track', id: 'ambience' }, parameterId: 'mute' },
			timebase: 'absolute-samples', points: [{ id: 'open', position: 0, value: 0 }, { id: 'closed', position: 19_200, value: 1 }],
			segments: [{ kind: 'hold' }] }],
	});
}

export async function tracktionFolderArchive(options?: Parameters<typeof tracktionFolderProject>[0]) {
	const project = tracktionFolderProject(options);
	const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: crypto.randomUUID() });
	try {
		for (const [index, source] of project.sources.entries()) {
			assert.ok(source.kind === 'audio');
			const writer = await store.beginSourceWrite(source.storageKey, source);
			const amplitude = voices[index]!.amplitude;
			for (let offset = 0; offset < folderMixFrames; offset += source.chunkFrames) {
				const length = Math.min(source.chunkFrames, folderMixFrames - offset);
				const channels = [amplitude, -amplitude / 2].map(level => {
					const samples = new Float32Array(length);
					return samples.fill(level, Math.max(0, 480 - offset));
				});
				await writer.write(channels);
			}
			await writer.commit();
		}
		const { blob } = await exportScapeProject(project, store);
		assert.ok(blob);
		return { project, blob };
	} finally { await store.close(); }
}

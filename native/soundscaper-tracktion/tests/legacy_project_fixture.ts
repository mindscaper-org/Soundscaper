/* SPDX-License-Identifier: AGPL-3.0-only */

import { createAudioClip, createAudioSource, createAudioTrack } from '../../../src/common/editor/project-media-factory.ts';
import { exportScapeProject } from '../../../src/common/editor/scape-project.js';
import { createProjectStore } from '../../../src/common/editor/storage.js';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';

export async function legacySoundscaperArchive(withEffect = false): Promise<Blob> {
	const source = createAudioSource({ id: 'pcm', name: 'Stereo source', storageKey: 'pcm', sampleRate: 48_000,
		channelCount: 2, chunkFrames: 128, frameCount: 128 });
	const project = createSoundscaperProject({
		title: 'Previous Mix', sources: [source],
		...(withEffect ? { master: { effects: [{ id: 'effect', type: 'audacity-invert', enabled: true, params: {} }] } } : {}),
		tracks: [createAudioTrack({ id: 'one', name: 'Drums & keys', gain: 0.5, clipIds: ['first'] }),
			createAudioTrack({ id: 'two', name: 'Second track', mute: true, clipIds: ['second'] })],
		clips: [createAudioClip({ id: 'first', title: '<Lead>', sourceId: source.id, timelineStartFrame: 64,
			sourceStartFrame: 24, sourceDurationFrames: 64, durationFrames: 64 }),
		createAudioClip({ id: 'second', title: 'Muted take', sourceId: source.id, timelineStartFrame: 64,
			sourceStartFrame: 0, sourceDurationFrames: 64, durationFrames: 64 })],
	});
	const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: `tracktion-legacy-${crypto.randomUUID()}` });
	try {
		const writer = await store.beginSourceWrite(source.id, { name: source.name, mimeType: 'audio/wav',
			sampleRate: source.sampleRate, channelCount: source.channelCount, chunkFrames: source.chunkFrames });
		await writer.write([Float32Array.from({ length: 128 }, (_, frame) => frame / 256), new Float32Array(128).fill(-0.5)]);
		await writer.commit();
		const { blob } = await exportScapeProject(project, store);
		if (!blob) throw new Error('Could not export the legacy Soundscaper project fixture.');
		return blob;
	} finally { await store.close(); }
}

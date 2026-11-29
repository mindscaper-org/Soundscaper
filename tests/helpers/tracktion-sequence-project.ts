/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createAudioClip, createAudioSource, createAudioTrack } from '../../src/common/editor/project-media-factory.ts';
import { exportScapeProject } from '../../src/common/editor/scape-project.js';
import { createProjectStore } from '../../src/common/editor/storage.js';
import { createSoundscaperProject } from '../../src/soundscaper/editor-project.ts';

const rate = 48_000;
const takes = [
	{ id: 'alternate', name: 'Alternate take', length: 36_000, amplitude: .25 },
	{ id: 'primary', name: 'Primary take', length: 30_000, amplitude: .125 },
] as const;

export function tracktionSequenceProject() {
	return createSoundscaperProject({
		id: 'tracktion-sequences', title: 'Two timelines', sampleRate: rate, primarySequenceId: 'primary',
		sources: takes.map(({ id, length }) => createAudioSource({ id: `${id}-source`, sampleRate: rate, frameCount: length, channelCount: 2 })),
		tracks: takes.map(({ id, name }) => createAudioTrack({ id: `${id}-track`, name, clipIds: [`${id}-clip`] })),
		clips: takes.map(({ id, name, length }) => createAudioClip({ id: `${id}-clip`, title: name, sourceId: `${id}-source`,
			durationFrames: length, sourceDurationFrames: length })),
		trackFolders: takes.map(({ id, name }) => ({ id: `${id}-folder`, name, mute: false })),
		sequences: takes.map(({ id, name }, index) => ({ id, name, rate: { num: 24 + index, den: 1 }, trackNodes: [
			{ kind: 'folder', id: `${id}-folder`, parentFolderId: null },
			{ kind: 'track', id: `${id}-track`, parentFolderId: `${id}-folder` },
		] })),
		timelineAnnotations: [{ id: 'alternate-region', sequenceId: 'alternate', name: 'Alternate region', kind: 'region',
			anchor: 'sample', startFrame: 6_000, endFrame: 30_000, color: 'auto', batchId: null, opaqueExtensions: {} }],
		masteringSequences: [{ id: 'alternate-order', sequenceId: 'alternate', name: 'Alternate order',
			entries: [{ id: 'opening', annotationId: 'alternate-region' }] }],
	});
}

export async function tracktionSequenceArchive() {
	const project = tracktionSequenceProject();
	const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: crypto.randomUUID() });
	try {
		for (const { id, length, amplitude } of takes) {
			const source = project.sources.find(source => source.id === `${id}-source`);
			assert.ok(source?.kind === 'audio');
			const writer = await store.beginSourceWrite(source.storageKey, source);
			for (let offset = 0; offset < length; offset += source.chunkFrames) {
				const size = Math.min(source.chunkFrames, length - offset);
				await writer.write([amplitude, -amplitude / 2].map(level => new Float32Array(size).fill(level)));
			}
			await writer.commit();
		}
		const { blob } = await exportScapeProject(project, store);
		assert.ok(blob);
		return { project, blob };
	} finally { await store.close(); }
}

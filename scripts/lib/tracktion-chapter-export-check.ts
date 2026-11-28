/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import type { Page } from 'playwright-core';

import { createAudioClip, createAudioSource, createAudioTrack, createLabelTrack } from '../../src/common/editor/project-media-factory.ts';
import { exportScapeProject } from '../../src/common/editor/scape-project.js';
import { createProjectStore } from '../../src/common/editor/storage.js';
import { createSoundscaperProject } from '../../src/soundscaper/editor-project.ts';
import { readWavePcm } from '../../tests/helpers/read-wave-pcm.ts';
import { exportDesktopArchive, openArchiveExport } from './tracktion-stem-export-check.ts';

const sampleRate = 48_000;
const middle = sampleRate / 2;

export async function verifyTracktionDesktopChapters(page: Page, split: 'markers' | 'labels') {
	const id = `tracktion-chapters-${split}`;
	const output = split === 'markers' ? 'Chapters (split by markers)' : 'Chapters (split by labels)';
	const archive = await exportDesktopArchive(page, async () => openArchiveExport(page, await chapterFixture(id), id, `Chapters by ${split}`, output));
	const reader = new ZipReader(new Uint8ArrayReader(archive), { useWebWorkers: false });
	try {
		const names = split === 'markers' ? ['Lead', 'Coda'] : ['Intro', 'Outro'];
		const lengths = split === 'markers' ? [middle, middle] : [4_000, 10_000];
		const entries = (await reader.getEntries()).filter(entry => entry.filename.endsWith('.wav'));
		assert.equal(entries.length, 2);
		for (const [index, entry] of entries.entries()) {
			assert.ok(!entry.directory && entry.filename.includes(names[index]!));
			const wave = readWavePcm(await entry.getData(new Uint8ArrayWriter()));
			assert.equal(wave.sampleRate, sampleRate);
			assert.deepEqual(wave.channels.map(channel => channel.length), [lengths[index], lengths[index]]);
			for (const [channel, gain] of [1, -2].entries()) {
				const expected = (index + 1) * gain / 8;
				assert.ok(wave.channels[channel]?.every(sample => Math.abs(sample - expected) < 2e-6));
			}
		}
	} finally { await reader.close(); }
}

async function chapterFixture(id: string) {
	const source = createAudioSource({ id: 'music', sampleRate, frameCount: sampleRate, channelCount: 2, chunkFrames: sampleRate });
	const clip = createAudioClip({ id: 'music-clip', sourceId: source.id, durationFrames: sampleRate, sourceDurationFrames: sampleRate,
		fadeInFrames: 0, fadeOutFrames: 0 });
	const project = createSoundscaperProject({ id, sampleRate, sources: [source], clips: [clip], tracks: [
		createAudioTrack({ id: 'music-track', clipIds: [clip.id] }),
		createLabelTrack({ id: 'labels', labels: [
			{ id: 'intro', title: 'Intro', startFrame: 4_000, endFrame: 8_000 },
			{ id: 'outro', title: 'Outro', startFrame: 26_000, endFrame: 36_000 },
		] }),
	], timelineAnnotations: [0, middle, 2 * sampleRate].map((positionFrame, index) => ({
		id: `marker-${index}`, name: ['Lead', 'Coda', 'After audio'][index], sequenceId: 'main-sequence',
		kind: 'marker', anchor: 'sample', color: 'auto', batchId: null, opaqueExtensions: {}, positionFrame,
	})) });
	const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: crypto.randomUUID() });
	try {
		const writer = await store.beginSourceWrite(source.storageKey, source);
		await writer.write([.125, -.25].map(sample => new Float32Array(sampleRate).fill(sample, 0, middle).fill(sample * 2, middle)));
		await writer.commit();
		const { blob } = await exportScapeProject(project, store);
		assert.ok(blob);
		return blob;
	} finally { await store.close(); }
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import type { ElectronApplication, Page } from 'playwright-core';

import { createExportPlan } from '../../src/common/editor/export.js';
import { createAudioClip, createAudioSource, createAudioTrack } from '../../src/common/editor/project-media-factory.ts';
import { exportScapeProject } from '../../src/common/editor/scape-project.js';
import { createProjectStore } from '../../src/common/editor/storage.js';
import { createSoundscaperProject } from '../../src/soundscaper/editor-project.ts';
import { chooseDropdown, openExportDialog, readDownloadBytes, waitForProjectActivation } from '../../tests/browser/audio-editor-test-helpers.js';
import { readWavePcm } from '../../tests/helpers/read-wave-pcm.ts';
import { readTracktionDesktopExport } from './tracktion-desktop-export-destination.ts';

const sampleRate = 48_000;
const delay = 12_007;
const first = 12_000;
const last = 36_005;
const earlier = first - 31;
const included = last - 15;

export async function verifyTracktionTailExports(page: Page, target: true | ElectronApplication) {
	const { archive, project, tailFrames } = await tailProject();
	const editor = page.locator('#kw-audio-editor-design-system[data-audio-editor-bound="true"]');
	await editor.locator('[data-aup4-input]').setInputFiles({ name: 'Export tails.sscape', mimeType: 'application/zip',
		buffer: Buffer.from(await archive.arrayBuffer()) });
	await editor.and(page.locator(`[data-project-id="${project.id}"]`)).waitFor();
	await waitForProjectActivation(editor);
	const dialog = await openExportDialog(page, editor);
	const output = dialog.getByRole('group', { name: 'Output', exact: true });
	await chooseDropdown(page, output, 'Current selection');
	await dialog.getByRole('checkbox', { name: 'Include effect tails up to 10 seconds', exact: true }).check();
	const selected = await exportWav();
	const regionFrames = last - first;
	assert.ok(tailFrames >= delay);
	assert.equal(selected.channels[0]?.length, regionFrames + tailFrames);
	assertStereoSample(selected.channels, earlier + delay - first, .375, -.125);
	assertStereoSample(selected.channels, included + delay - first, .25, -.5);
	assertStereoSample(selected.channels, included + 2 * delay - first, .0025, -.005);
	assertStereoSample(selected.channels, last + delay - first, 0, 0);
	await chooseDropdown(page, output, 'In/Out (looping region)');
	await dialog.getByRole('checkbox', { name: 'Render as loop', exact: true }).check();
	const loop = await exportWav();
	assert.equal(loop.channels[0]?.length, regionFrames);
	assertStereoSample(loop.channels, earlier + delay - first, 0, 0);
	assertStereoSample(loop.channels, (included + delay - first) % regionFrames, .25, -.5);
	assertStereoSample(loop.channels, (last + delay - first) % regionFrames, 0, 0);
	return [
		{ start: 0, end: last + tailFrames, clipInput: { end: last, isolateStart: false } },
		{ start: first, end: last + tailFrames, clipInput: { end: last, isolateStart: true } },
	];

	async function exportWav() {
		if (target !== true) return readWavePcm(await readTracktionDesktopExport(target, dialog));
		const download = dialog.locator('[data-export-download]');
		const previous = await download.count() ? await download.getAttribute('href') : null;
		await dialog.getByRole('button', { name: 'Export', exact: true }).click();
		await download.waitFor({ timeout: 20_000 });
		const current = page.locator('[data-export-download]').and(page.locator(`:not([href="${previous}"])`));
		await current.waitFor();
		return readWavePcm(await readDownloadBytes(page, current));
	}
}

function assertStereoSample(channels: readonly Float32Array[], frame: number, left: number, right: number) {
	for (const [index, expected] of [left, right].entries()) {
		const actual = channels[index]?.[frame];
		assert.ok(actual !== undefined && Math.abs(actual - expected) < 2e-6,
			`Channel ${index} frame ${frame} was ${actual}, expected ${expected}.`);
	}
}

async function tailProject() {
	const source = createAudioSource({ id: 'tail-pulses', sampleRate, frameCount: 65_000, channelCount: 2, chunkFrames: 65_000 });
	const clip = createAudioClip({ id: 'tail-clip', title: 'Delay pulse source', sourceId: source.id, durationFrames: source.frameCount,
		sourceDurationFrames: source.frameCount, fadeInFrames: 0, fadeOutFrames: 0 });
	const track = createAudioTrack({ id: 'tail-track', name: 'Delay pulse track', clipIds: [clip.id], effects: [
		{ id: 'tail-delay', type: 'delay', enabled: true, params: { time: delay / sampleRate, mix: 1, feedback: .01 } },
	] });
	const range = { startFrame: first, endFrame: last };
	const project = createSoundscaperProject({ id: 'tracktion-export-tail', sources: [source], tracks: [track], clips: [clip],
		selection: { ...range, clipIds: [], trackIds: [track.id] }, loop: { ...range, enabled: true } });
	const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: crypto.randomUUID() });
	try {
		const writer = await store.beginSourceWrite(source.storageKey, source);
		const left = new Float32Array(source.frameCount);
		const right = new Float32Array(source.frameCount);
		left[earlier] = .375; right[earlier] = -.125;
		left[included] = .25; right[included] = -.5;
		left[last] = .75; right[last] = -.625;
		await writer.write([left, right]);
		await writer.commit();
		const { blob: archive } = await exportScapeProject(project, store);
		assert.ok(archive);
		const { tailFrames } = createExportPlan(project, { range: 'selection', includeTail: true, format: 'wav' });
		return { archive, project, tailFrames };
	} finally { await store.close(); }
}

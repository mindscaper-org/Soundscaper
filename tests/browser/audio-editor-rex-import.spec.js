/* SPDX-License-Identifier: AGPL-3.0-only */

import { readFile } from 'node:fs/promises';
import { strFromU8, unzipSync } from 'fflate';
import { legacyRexFixture } from '../helpers/rex-import-fixture.ts';
import { expect, test } from './audio-editor-test-fixtures.js';
import {
	bootEditor, chooseExportProjectFileAction, chooseFileAction, clipByName, collectClientErrors,
	disableNativeSavePicker, downloadBytes, openSourceMonitor,
} from './audio-editor-test-helpers.js';

test('File Import and Save preserve ReCycle audio, clip slice guides and loop tempo', async ({ page }) => {
	test.setTimeout(60_000);
	await disableNativeSavePicker(page);
	const errors = collectClientErrors(page);
	const editor = await bootEditor(page, '/embed/en/');
	const choosing = page.waitForEvent('filechooser');
	await chooseFileAction(page, editor, 'Import');
	await (await choosing).setFiles([
		{ name: 'Packed slices.rex', mimeType: 'application/octet-stream', buffer: legacyRexFixture() },
		{ name: 'Stereo slices.rx2', mimeType: '', buffer: await readFile(new URL('../fixtures/rex/stereo-24.rx2', import.meta.url)) },
		{ name: 'ReCycle download.bin', mimeType: 'audio/x-rex', buffer: legacyRexFixture() },
	]);
	await expect(editor).toHaveAttribute('data-clip-count', '3', { timeout: 30_000 });
	await expect(editor).not.toHaveAttribute('data-edit-block-reason', 'importing');
	const monitor = await openSourceMonitor(page, editor, clipByName(editor, 'Stereo slices.rx2'));
	const waveform = monitor.getByRole('region', { name: 'Source waveform' });
	await expect(waveform.getByRole('img', { name: 'Slice 1', exact: true })).toBeVisible();
	await expect(waveform.getByRole('img', { name: 'Slice 2', exact: true })).toBeVisible();
	await waveform.getByRole('button', { name: 'Trim source start', exact: true }).press('Shift+ArrowRight');
	await expect(waveform.getByRole('img', { name: 'Slice 1', exact: true })).toHaveCount(0);
	await expect(waveform.getByRole('img', { name: 'Slice 2', exact: true })).toBeVisible();
	const saving = page.waitForEvent('download');
	await chooseExportProjectFileAction(page, editor);
	const archive = unzipSync(await downloadBytes(await saving));
	const project = JSON.parse(strFromU8(archive['project.json']));
	expect(project.sources).toHaveLength(3);
	for (const [name, format, channels] of [['Packed slices.rex', 'rex', 1], ['Stereo slices.rx2', 'rex2', 2], ['ReCycle download.bin', 'rex', 1]]) {
		const source = project.sources.find(source => source.name === name);
		expect(source).toMatchObject({ sampleRate: 8_000, frameCount: 4_000, channelCount: channels, mimeType: 'audio/x-rex',
			opaqueExtensions: { 'soundscaper.rex-loop': { format, tempoBpm: 120, previewTempoBpm: 120, sliceFrames: [0, 2_000] } },
		});
		const samples = Buffer.from(archive[`audio/${source.id}.f32c`]);
		expect(samples.readUInt32LE(0)).toBe(4_000);
		expect(samples.readFloatLE(4)).toBe(format === 'rex' ? .25 : -15 / 128);
	}
	expect(project.timelineAnnotations).toEqual([]);
	expect(errors).toEqual([]);
});

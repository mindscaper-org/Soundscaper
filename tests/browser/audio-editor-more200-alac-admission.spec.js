/* SPDX-License-Identifier: AGPL-3.0-only */
import { strFromU8, unzipSync } from 'fflate';
import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseExportProjectFileAction, chooseFileAction, disableNativeSavePicker, downloadBytes } from './audio-editor-test-helpers.js';
import { alacM4a48_000Fixture } from '../helpers/os-audio-codec-fixtures.ts';
import { referenceAlacPcm16 } from '../helpers/alac-reference.ts';

for (const mode of ['ordinary', 'generic filename', 'trimmed edit']) test(`bundled ALAC import preserves PCM through File Import and Save (${mode})`, async ({ page }) => {
	await disableNativeSavePicker(page);
	const editor = await bootEditor(page, '/embed/en/');
	const bytes = Buffer.from(alacM4a48_000Fixture());
	const expected = Buffer.from(await referenceAlacPcm16(bytes));
	const generic = mode === 'generic filename';
	const trimmed = mode === 'trimmed edit';
	if (trimmed) {
		const edit = bytes.indexOf('elst');
		bytes.writeUInt32BE(80, edit + 12);
		bytes.writeUInt32BE(480, edit + 16);
	}
	const pending = page.waitForEvent('filechooser');
	await chooseFileAction(page, editor, 'Import');
	await (await pending).setFiles({ name: generic ? 'Lossless.bin' : 'Lossless.m4a',
		mimeType: generic ? 'application/octet-stream' : 'audio/mp4', buffer: bytes });
	await expect(editor).toHaveAttribute('data-clip-count', '1', { timeout: 30_000 });
	await expect(editor).not.toHaveAttribute('data-edit-block-reason', 'importing');
	const downloading = page.waitForEvent('download');
	await chooseExportProjectFileAction(page, editor);
	const entries = unzipSync(await downloadBytes(await downloading));
	const project = JSON.parse(strFromU8(entries['project.json']));
	expect(project.sources).toHaveLength(1);
	const frames = trimmed ? 3840 : 4800;
	const start = trimmed ? 480 : 0;
	expect(project.sources[0]).toMatchObject({ sampleRate: 48_000, frameCount: frames, channelCount: 2, mimeType: 'audio/mp4' });
	const [, payload] = Object.entries(entries).find(([name]) => name.endsWith('.f32c'));
	const pcm = Buffer.from(payload);
	expect(pcm.readUInt32LE(0)).toBe(frames);
	const expectedPlanar = Buffer.alloc(frames * 2 * 4);
	for (let channel = 0; channel < 2; channel++) {
		for (let frame = 0; frame < frames; frame++) {
			expectedPlanar.writeFloatLE(expected.readInt16LE(((start + frame) * 2 + channel) * 2) / 32768, (channel * frames + frame) * 4);
		}
	}
	expect(pcm.subarray(4).equals(expectedPlanar)).toBe(true);
});

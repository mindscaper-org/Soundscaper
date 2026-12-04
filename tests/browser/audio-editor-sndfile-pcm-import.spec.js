/* SPDX-License-Identifier: AGPL-3.0-only */

import { strFromU8, unzipSync } from 'fflate';
import { encodeWav } from '../../src/common/editor/wav.js';
import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseExportProjectFileAction, chooseFileAction, disableNativeSavePicker, downloadBytes } from './audio-editor-test-helpers.js';

const frames = 4800;
const samples = new Float32Array(frames).fill(0.25);

function wave(container) {
	return Buffer.from(encodeWav([samples], { container, sampleRate: 48_000, bitDepth: 16, dither: 'none',
		markers: [{ sampleOffset: 1200, label: container === 'bw64' ? 'BW64 cue' : 'WAV cue' }],
	}));
}

function caf() {
	const bytes = Buffer.alloc(68 + frames * 4);
	bytes.write('caff'); bytes.writeUInt16BE(1, 4);
	bytes.write('desc', 8); bytes.writeBigUInt64BE(32n, 12);
	bytes.writeDoubleBE(44_100, 20); bytes.write('lpcm', 28);
	[1, 4, 1, 1, 32].forEach((value, index) => bytes.writeUInt32BE(value, 32 + index * 4));
	bytes.write('data', 52); bytes.writeBigUInt64BE(BigInt(frames * 4 + 4), 56);
	for (let frame = 0; frame < frames; frame++) bytes.writeFloatBE(-0.5, 68 + frame * 4);
	return bytes;
}

test('File Import decodes WAV and CAF with libsndfile and keeps BW64 on the maintained reader', async ({ page }) => {
	await disableNativeSavePicker(page);
	const payloads = [];
	page.on('request', request => { if (/\/sndfile-codec-[\w-]+\.wasm$/u.test(request.url())) payloads.push(request.url()); });
	const editor = await bootEditor(page, '/embed/en/');
	const bw64Picker = page.waitForEvent('filechooser');
	await chooseFileAction(page, editor, 'Import');
	await (await bw64Picker).setFiles({ name: 'broadcast.bw64', mimeType: 'audio/wav', buffer: wave('bw64') });
	await expect(editor).toHaveAttribute('data-clip-count', '1');
	expect(payloads).toHaveLength(0);
	const pcmPicker = page.waitForEvent('filechooser');
	await chooseFileAction(page, editor, 'Import');
	await (await pcmPicker).setFiles({ name: 'ordinary.wav', mimeType: 'audio/wav', buffer: wave('auto') });
	await expect(editor).toHaveAttribute('data-clip-count', '2');
	expect(payloads.length).toBeGreaterThan(0);
	const cafPicker = page.waitForEvent('filechooser');
	await chooseFileAction(page, editor, 'Import');
	await (await cafPicker).setFiles({ name: 'float.caf', mimeType: 'audio/x-caf', buffer: caf() });
	await expect(editor).toHaveAttribute('data-clip-count', '3');
	const saving = page.waitForEvent('download');
	await chooseExportProjectFileAction(page, editor);
	const archive = unzipSync(await downloadBytes(await saving));
	const project = JSON.parse(strFromU8(archive['project.json']));
	for (const [name, sampleRate, sample] of [['broadcast.bw64', 48_000, 0.25], ['ordinary.wav', 48_000, 0.25], ['float.caf', 44_100, -0.5]]) {
		const source = project.sources.find(entry => entry.name === name);
		expect(source).toMatchObject({ sampleRate, frameCount: frames, channelCount: 1 });
		const pcm = Buffer.from(archive[`audio/${source.id}.f32c`]);
		expect(pcm.readFloatLE(4)).toBe(sample);
		expect(pcm.readFloatLE(pcm.length - 4)).toBe(sample);
	}
	expect(project.timelineAnnotations.map(annotation => annotation.name).sort()).toEqual(['BW64 cue', 'WAV cue']);
});

test('the Project Bin chooser exposes PCM files even if the operating system reports a generic MIME type', async ({ page }) => {
	const editor = await bootEditor(page, '/embed/en/');
	const picker = editor.locator('[data-project-bin-input]');
	const accepted = (await picker.getAttribute('accept')).split(',');
	for (const suffix of ['.au', '.caf', '.iff', '.paf', '.sds', '.sf', '.snd', '.sph', '.voc', '.w64']) {
		expect(accepted).toContain(suffix);
	}
	await picker.setInputFiles({ name: 'A field recording.caf', mimeType: 'application/octet-stream', buffer: caf() });
	await expect(editor.getByRole('listitem', { name: 'Project bin: A field recording' })).toBeVisible();
});

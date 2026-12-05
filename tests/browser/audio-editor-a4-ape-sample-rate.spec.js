/* SPDX-License-Identifier: AGPL-3.0-only */
import { strFromU8, unzipSync } from 'fflate';
import { nativeApeFixture } from '../helpers/native-ape-fixture.ts';
import { encodeWav } from '../../src/common/editor/wav.js';
import { inspectWavBlobPcm } from '../../src/common/editor/wav-import.js';
import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseDropdown, chooseExportProjectFileAction, chooseFileAction, disableNativeSavePicker, downloadBytes,
	openExportDialog, readDownloadBytes } from './audio-editor-test-helpers.js';

async function exportFloatWave(page, editor) {
	const dialog = await openExportDialog(page, editor);
	await dialog.locator('[data-export-field="sampleRate"] input').fill('32000');
	await dialog.locator('[data-export-field="sampleRate"] input').press('Tab');
	await chooseDropdown(page, dialog.locator('[data-export-field="bitDepth"]'), '32-bit Float');
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	const link = dialog.locator('[data-export-download]'); await expect(link).toBeVisible({ timeout: 20_000 });
	return readDownloadBytes(page, link);
}

for (const format of ['ape', 'ape-open', 'opaque']) test(`Monkey’s Audio ${format} retains 32 kHz PCM through import, save and WAV export`, async ({ page, browser }) => {
	test.setTimeout(60_000);
	await page.addInitScript(() => {
		const Native = globalThis.AudioContext;
		globalThis.AudioContext = class extends Native { constructor(options) { super({ ...options, sampleRate: options?.sampleRate ?? 44_100 }); } };
		const decode = BaseAudioContext.prototype.decodeAudioData;
		BaseAudioContext.prototype.decodeAudioData = function (bytes, ...callbacks) {
			if (new DataView(bytes).getUint32(0) === 0x4d414320) throw new Error('No native APE decoder');
			return decode.call(this, bytes, ...callbacks);
		};
		const property = Object.getOwnPropertyDescriptor(AudioBufferSourceNode.prototype, 'buffer');
		globalThis.__apeNativeBuffers = [];
		Object.defineProperty(AudioBufferSourceNode.prototype, 'buffer', { ...property, set(buffer) {
			property.set.call(this, buffer);
			if (buffer) globalThis.__apeNativeBuffers.push({ native: buffer instanceof AudioBuffer, frames: buffer.length, channels: buffer.numberOfChannels, sampleRate: buffer.sampleRate });
		} });
	});
	const { file: original, channels } = nativeApeFixture();
	const file = format === 'opaque' ? new File([original], 'Reference.bin', { type: 'application/octet-stream' }) : original;
	await disableNativeSavePicker(page); const editor = await bootEditor(page, '/embed/en/');
	const choosing = page.waitForEvent('filechooser');
	await chooseFileAction(page, editor, format === 'ape-open' ? 'Open' : 'Import');
	await (await choosing).setFiles({ name: file.name, mimeType: file.type, buffer: Buffer.from(await file.arrayBuffer()) });
	await expect(editor).toHaveAttribute('data-clip-count', '1', { timeout: 10_000 });
	const saving = page.waitForEvent('download'); await chooseExportProjectFileAction(page, editor);
	const entries = unzipSync(await downloadBytes(await saving)), project = JSON.parse(strFromU8(entries['project.json']));
	expect(project.sources[0]).toMatchObject({ sampleRate: 32_000, frameCount: 4800, channelCount: 2 });
	const pcm = Buffer.from(entries[`audio/${project.sources[0].id}.f32c`]); let error = 0;
	for (let channel = 0; channel < 2; channel++) for (let frame = 0; frame < 4800; frame++) {
		error = Math.max(error, Math.abs(pcm.readFloatLE(4 + (channel * 4800 + frame) * 4) - channels[channel][frame]));
	}
	expect(error).toBeLessThan(1e-7);
	await page.evaluate(() => { globalThis.__apeNativeBuffers = []; });
	const wave = await exportFloatWave(page, editor);
	expect(await inspectWavBlobPcm(new Blob([wave]))).toMatchObject({ sampleRate: 32_000, frameCount: 4800, channelCount: 2 });
	const playedBuffers = await page.evaluate(() => globalThis.__apeNativeBuffers);
	expect(playedBuffers.length).toBeGreaterThan(0); expect(playedBuffers.every(buffer => buffer.native)).toBe(true);
	// An independent float WAV import provides a control for export resampling.
	const referencePage = await browser.newPage();
	try {
		await disableNativeSavePicker(referencePage);
		const referenceEditor = await bootEditor(referencePage, '/embed/en/');
		const control = encodeWav(channels, { sampleRate: 32_000, bitDepth: 32, float: true });
		const choosingControl = referencePage.waitForEvent('filechooser');
		await chooseFileAction(referencePage, referenceEditor, 'Import');
		await (await choosingControl).setFiles({ name: 'Reference PCM.wav', mimeType: 'audio/wav', buffer: Buffer.from(control) });
		await expect(referenceEditor).toHaveAttribute('data-clip-count', '1');
		const controlWave = await exportFloatWave(referencePage, referenceEditor);
		const samples = await page.evaluate(async files => Promise.all(files.map(async bytes => {
			const buffer = await new OfflineAudioContext(2, 1, 32_000).decodeAudioData(Uint8Array.from(bytes).buffer);
			return [0, 1].map(channel => [...buffer.getChannelData(channel)]);
		})), [[...wave], [...controlWave]]);
		error = 0;
		for (let channel = 0; channel < 2; channel++) for (let frame = 0; frame < 4800; frame++) error = Math.max(error, Math.abs(samples[0][channel][frame] - samples[1][channel][frame]));
		expect(error).toBeLessThan(1e-7);
		expect(Math.max(...samples[0][0])).toBeGreaterThan(.1);
	} finally { await referencePage.close(); }
});

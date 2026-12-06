/* SPDX-License-Identifier: AGPL-3.0-only */

import { readFile } from 'node:fs/promises';
import { referenceAlacPcm16 } from '../helpers/alac-reference.ts';
import { openLegacyAudioDecoder } from '../../src/common/editor/legacy-audio/legacy-audio-codec.ts';
import { expect, test, createWavFixture } from './audio-editor-test-fixtures.js';
import {
	bootEditor, chooseCustomChannelMapping, chooseDropdown, collectClientErrors, disableNativeSavePicker,
	chooseCommandAction, chooseFileAction, importFiles, openExportDialog, readDownloadBytes, registerAudioEditorHooks,
	sourcePeakChannels, clipByName,
} from './audio-editor-test-helpers.js';
import { chooseExportFormat } from './helpers/export-format-selection.js';

// The stereo loop covers the ordinary PCM and compressed-file export formats.
const FORMATS = [
	['WAV', 'wav', 'RIFF'], ['Broadcast WAV (BWF)', 'wav', 'RIFF'], ['BW64 / ADM', 'wav', 'BW64'],
	['AIFF', 'aiff', 'FORM'], ['FLAC', 'flac', 'fLaC'],
	['MP3', 'mp3', null], ['Ogg Vorbis', 'ogg', 'OggS'],
	['Opus', 'opus', 'OggS'], ['WavPack', 'wv', 'wvpk'], ['MP2', 'mp2', null], ['WMAv2', 'wma', null],
];
test.describe('audio exporter round trips', () => {
	registerAudioEditorHooks();
	test('separates the audio format groups and explains them on hover and by keyboard', async ({ page }) => {
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [createWavFixture({ name: 'formats.wav', frequency: 330 })]);
		const dialog = await openExportDialog(page, editor);
		await dialog.getByRole('group', { name: 'Format', exact: true }).getByRole('button').click();
		const list = page.getByRole('listbox', { name: 'Format: Uncompressed audio', exact: true });
		await expect(list.getByRole('separator')).toHaveCount(2);
		await expect(list.locator(':scope > [role="option"], :scope > [role="separator"]')).toHaveText([
			'Uncompressed audio', 'MP3', 'FLAC', 'Opus',
			'', 'WavPack', 'MLP', 'TrueHD', 'Monkey’s Audio (APE)', 'Apple Lossless (ALAC / M4A)',
			'', 'Ogg Vorbis', 'MP2', 'Musepack (MPC)', 'AMR', 'E-AC-3', 'DCA (Core)', 'Subband ADPCM (16-bit)',
			'Subband ADPCM (24-bit)', 'Telephony', 'Raw (headerless)', 'Core Audio Format (CAF)', 'Other audio formats',
			'AC-3', 'AAC', 'WMAv2',
		]);
		const tooltip = page.getByRole('tooltip');
		await list.getByRole('option', { name: 'Uncompressed audio', exact: true }).hover();
		await expect(tooltip).toHaveText('Choose a file header and sample encoding for uncompressed audio.');
		await list.getByRole('option', { name: 'Opus', exact: true }).hover();
		await list.press('ArrowDown');
		await expect(tooltip).toContainText('Lossless compressed format');
		await list.getByRole('option', { name: 'AC-3', exact: true }).hover();
		await expect(tooltip).toHaveText('Lossy audio format, also known as Dolby Digital™.');
		await expect(list.getByRole('option', { name: 'AC-3', exact: true })).toHaveAccessibleDescription(/Dolby Digital™/u);
		await list.press('Escape');
		await expect(list).toHaveCount(0);
		await expect(tooltip.filter({ hasText: 'Dolby Digital™' })).toHaveCount(0);
	});

	test('Raw (headerless) exports big-endian float64 and imports it with the same sample format', async ({ page }) => {
		await disableNativeSavePicker(page);
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [createWavFixture({ name: 'raw-source.wav', frequency: 330, channelCount: 1, channelAmplitudes: [0.25] })]);
		const dialog = await openExportDialog(page, editor);
		await chooseExportFormat(page, dialog, 'Raw (headerless)');
		await chooseDropdown(page, dialog.getByRole('group', { name: 'Sample format', exact: true }), '64-bit Float');
		await chooseDropdown(page, dialog.getByRole('group', { name: 'Byte order', exact: true }), 'Big endian');
		await dialog.getByRole('radio', { name: 'Mono', exact: true }).check();
		await dialog.getByRole('button', { name: 'Export', exact: true }).click();
		const link = dialog.locator('[data-export-download]');
		await expect(link).toHaveAttribute('download', /\.raw$/u);
		const buffer = Buffer.from(await readDownloadBytes(page, link));
		expect(buffer.length % 8).toBe(0);
		expect(Math.abs(buffer.readDoubleBE(10 * 8))).toBeGreaterThan(0.01);
		await dialog.getByRole('button', { name: 'Close', exact: true }).click();
		await chooseCommandAction(page, editor, 'Tools', 'Import raw data');
		const raw = page.getByRole('dialog', { name: 'Import raw data', exact: true });
		await raw.getByLabel('Raw PCM file').setInputFiles({ name: 'big-endian.raw', mimeType: 'application/octet-stream', buffer });
		await raw.getByRole('combobox', { name: 'Sample format', exact: true }).selectOption('float64');
		await raw.getByRole('combobox', { name: 'Byte order', exact: true }).selectOption('big');
		await raw.getByRole('spinbutton', { name: 'Sample rate', exact: true }).fill('48000');
		await raw.getByRole('button', { name: 'Import', exact: true }).click();
		await expect(raw).toBeHidden();
		await expect(editor).toHaveAttribute('data-clip-count', '2');
	});

	test('CAF with Apple Lossless exports and imports from File', async ({ page }) => {
		await disableNativeSavePicker(page);
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [createWavFixture({ name: 'caf-source.wav', frequency: 330, channelAmplitudes: [0.3, 0.1] })]);
		const dialog = await openExportDialog(page, editor);
		await chooseExportFormat(page, dialog, 'Core Audio Format (CAF)');
		await chooseDropdown(page, dialog.getByRole('group', { name: 'Sample format', exact: true }), '24-bit Apple Lossless');
		await dialog.getByRole('button', { name: 'Export', exact: true }).click();
		const link = dialog.locator('[data-export-download]');
		await expect(link).toHaveAttribute('download', /\.caf$/u);
		const buffer = Buffer.from(await readDownloadBytes(page, link));
		expect(buffer.toString('ascii', 0, 4)).toBe('caff');
		expect(buffer.toString('ascii', 28, 32)).toBe('alac');
		await dialog.getByRole('button', { name: 'Close', exact: true }).click();
		const pending = page.waitForEvent('filechooser');
		await chooseFileAction(page, editor, 'Import');
		await (await pending).setFiles({ name: 'lossless.caf', mimeType: 'audio/x-caf', buffer });
		await expect(editor).toHaveAttribute('data-clip-count', '2');
	});

	test('M4A with eight-channel Apple Lossless exports and imports from File', async ({ page }) => {
		await disableNativeSavePicker(page);
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [createWavFixture({ name: 'alac-source.wav', frequency: 330, channelAmplitudes: [0.3, 0.1] })]);
		const dialog = await openExportDialog(page, editor);
		await chooseExportFormat(page, dialog, 'Apple Lossless (ALAC / M4A)');
		await chooseDropdown(page, dialog.getByRole('group', { name: 'Sample format', exact: true }), '16-bit Apple Lossless');
		await chooseCustomChannelMapping(page, dialog, { outputs: 8, routes: (input, output) => input === 0 && output === 0 || input === 1 && output === 7 });
		await dialog.getByRole('button', { name: 'Export', exact: true }).click();
		const link = dialog.locator('[data-export-download]');
		await expect(link).toHaveAttribute('download', /\.m4a$/u);
		const buffer = Buffer.from(await readDownloadBytes(page, link));
		expect(buffer.toString('ascii', 4, 12)).toBe('ftypM4A ');
		expect(buffer.includes('alac')).toBe(true);
		const pcm = Buffer.from(await referenceAlacPcm16(buffer));
		const peaks = Array(8).fill(0);
		for (let offset = 0; offset < pcm.length; offset += 2) {
			const channel = offset / 2 % peaks.length;
			peaks[channel] = Math.max(peaks[channel], Math.abs(pcm.readInt16LE(offset)));
		}
		expect(peaks[0]).toBeGreaterThan(6553);
		expect(peaks[7]).toBeGreaterThan(2000);
		expect(peaks.slice(1, 7)).toEqual([0, 0, 0, 0, 0, 0]);
		await dialog.getByRole('button', { name: 'Close', exact: true }).click();
		const pending = page.waitForEvent('filechooser');
		await chooseFileAction(page, editor, 'Import');
		await (await pending).setFiles({ name: 'lossless.m4a', mimeType: 'audio/mp4', buffer });
		await expect(editor).toHaveAttribute('data-clip-count', '2');
	});

	test('Monkey’s Audio export downloads a decodable 24-bit stereo APE', async ({ page }) => {
		await disableNativeSavePicker(page);
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [createWavFixture({ name: 'ape-source.wav', frequency: 330, channelAmplitudes: [0.35, 0.1] })]);
		const dialog = await openExportDialog(page, editor);
		await chooseDropdown(page, dialog.getByRole('group', { name: 'Format', exact: true }), 'Monkey’s Audio (APE)');
		await dialog.getByRole('button', { name: 'Export', exact: true }).click();
		const link = dialog.locator('[data-export-download]');
		await expect(link).toHaveAttribute('download', /\.ape$/u);
		const bytes = Buffer.from(await readDownloadBytes(page, link));
		expect(bytes.toString('ascii', 0, 4)).toBe('MAC ');
		expect(bytes.readUInt16LE(68)).toBe(24);
		const decoder = await openLegacyAudioDecoder(bytes.length, 'ape', (offset, length) => bytes.subarray(offset, offset + length),
			() => readFile(new URL('../../src/common/editor/legacy-audio/legacy-audio.wasm', import.meta.url)));
		try {
			expect(decoder.channelCount).toBe(2);
			expect(decoder.sampleRate).toBe(48_000);
			let frames = 0;
			let audible = false;
			for (let pcm = decoder.read(); pcm; pcm = decoder.read()) {
				frames += pcm.length / 2;
				audible ||= pcm.some(sample => Math.abs(sample) > 0.1);
			}
			expect(frames).toBe(38_400);
			expect(audible).toBe(true);
		} finally { decoder.close(); }
	});

	test('MP2 exports MPEG-2 from the MPEG version control', async ({ page }) => {
		await disableNativeSavePicker(page);
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [createWavFixture({ name: 'mpeg-source.wav' })]);
		const dialog = await openExportDialog(page, editor);
		await chooseDropdown(page, dialog.getByRole('group', { name: 'Format', exact: true }), 'MP2');
		const version = dialog.getByRole('group', { name: 'MPEG version', exact: true });
		await expect(version.getByRole('button')).toContainText('MPEG-1');
		await chooseDropdown(page, version, 'MPEG-2');
		await expect(dialog.getByRole('button', { name: 'Format: MP2', exact: true })).toBeVisible();
		await expect(dialog.getByRole('spinbutton')).toHaveValue('24000');
		await dialog.getByRole('button', { name: 'Export', exact: true }).click();
		const link = dialog.locator('[data-export-download]');
		await expect(link).toHaveAttribute('download', /\.mp2$/u);
		const bytes = await readDownloadBytes(page, link);
		expect(bytes[0]).toBe(0xff);
		expect((bytes[1] >> 3) & 3).toBe(2);
		expect((bytes[1] >> 1) & 3).toBe(2);
	});

	test('AAC exports ADTS from the AAC mode control without WebCodecs', async ({ page }) => {
		await page.addInitScript(() => { globalThis.AudioEncoder = undefined; });
		await disableNativeSavePicker(page);
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [createWavFixture({ name: 'aac-source.wav' })]);
		const dialog = await openExportDialog(page, editor);
		await chooseDropdown(page, dialog.getByRole('group', { name: 'Format', exact: true }), 'AAC');
		const mode = dialog.getByRole('group', { name: 'AAC mode', exact: true });
		await expect(mode.getByRole('button')).toContainText('AAC-LC / M4A');
		await mode.getByRole('button').click();
		await expect(page.getByRole('option')).toHaveText(['AAC-LC / M4A', 'AAC-LC / ADTS']);
		await page.getByRole('option', { name: 'AAC-LC / ADTS', exact: true }).click();
		await expect(dialog.getByRole('button', { name: 'Format: AAC', exact: true })).toBeVisible();
		await dialog.getByRole('button', { name: 'Export', exact: true }).click();
		const link = dialog.locator('[data-export-download]');
		await expect(link).toHaveAttribute('download', /\.aac$/u);
		const bytes = await readDownloadBytes(page, link);
		expect(bytes[0]).toBe(0xff);
		expect(bytes[1] & 0xf6).toBe(0xf0);
		expect((bytes[2] >> 6) & 3).toBe(1);
	});

	test('WAV exports A-law from the Encoding control', async ({ page }) => {
		await disableNativeSavePicker(page);
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [createWavFixture({ name: 'speech.wav', channelAmplitudes: [0.3, 0.1] })]);
		const dialog = await openExportDialog(page, editor);
		await chooseDropdown(page, dialog.getByRole('group', { name: 'Encoding', exact: true }), 'G.711 A-law');
		await expect(dialog.getByRole('button', { name: 'Format: Uncompressed audio', exact: true })).toBeVisible();
		await expect(dialog.getByRole('spinbutton')).toHaveValue('8000');
		await expect(dialog.getByRole('radio', { name: 'Mono', exact: true })).toBeChecked();
		await dialog.getByRole('button', { name: 'Export', exact: true }).click();
		const link = dialog.locator('[data-export-download]');
		await expect(link).toHaveAttribute('download', /\.wav$/u);
		const bytes = Buffer.from(await readDownloadBytes(page, link));
		expect(bytes.toString('ascii', 0, 4)).toBe('RIFF');
		expect(bytes.toString('ascii', 8, 12)).toBe('WAVE');
		expect(bytes.readUInt16LE(20)).toBe(6);
		expect(bytes.readUInt16LE(22)).toBe(1);
		expect(bytes.readUInt32LE(24)).toBe(8_000);
	});

	test('switching WAV encodings and headers preserves compatible PCM options', async ({ page }) => {
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [createWavFixture({ name: 'pcm-settings.wav' })]);
		const dialog = await openExportDialog(page, editor);
		const encoding = dialog.getByRole('group', { name: 'Encoding', exact: true });
		const rate = dialog.getByRole('spinbutton');
		await rate.fill('96000');
		await rate.blur();
		await dialog.getByRole('radio', { name: 'Stereo', exact: true }).check();
		await chooseDropdown(page, encoding, 'G.711 A-law');
		await expect(rate).toHaveValue('8000');
		await expect(dialog.getByRole('radio', { name: 'Mono', exact: true })).toBeChecked();
		await chooseDropdown(page, encoding, '32-bit PCM');
		await expect(rate).toHaveValue('96000');
		await expect(dialog.getByRole('radio', { name: 'Stereo', exact: true })).toBeChecked();
		await chooseExportFormat(page, dialog, 'AIFF');
		await expect(encoding.getByRole('button')).toContainText('32-bit PCM');
	});

	test('changing only the PCM header marks a saved export preset as edited', async ({ page }) => {
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [createWavFixture({ name: 'preset-header.wav' })]);
		const dialog = await openExportDialog(page, editor);
		await dialog.getByRole('button', { name: 'Save preset', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Save as new preset', exact: true }).click();
		const naming = page.getByRole('dialog', { name: 'Save as new preset', exact: true });
		await naming.getByRole('textbox', { name: 'Preset name', exact: true }).fill('Archive PCM');
		await naming.getByRole('button', { name: 'Save preset', exact: true }).click();
		const preset = dialog.getByRole('button', { name: /^Preset(?::|$)/u });
		await expect(preset).toContainText('Archive PCM (custom)');
		await expect(preset).not.toContainText('*');
		await chooseExportFormat(page, dialog, 'AIFF');
		await expect(preset).toContainText('Archive PCM (custom)*');
	});

	for (const [label, formatTag, bitDepth] of [
		['8-bit unsigned PCM', 1, 8], ['32-bit PCM', 1, 32], ['64-bit Float', 3, 64],
	]) {
		test(`WAV exports ${label} from the Encoding control`, async ({ page }) => {
			await disableNativeSavePicker(page);
			const editor = await bootEditor(page, '/embed/en/');
			await importFiles(editor, [createWavFixture({ name: 'pcm-source.wav' })]);
			const dialog = await openExportDialog(page, editor);
			await chooseDropdown(page, dialog.getByRole('group', { name: 'Encoding', exact: true }), label);
			if (formatTag === 3) await expect(dialog.getByRole('group', { name: 'Dither', exact: true })).toHaveCount(0);
			await dialog.getByRole('button', { name: 'Export', exact: true }).click();
			const link = dialog.locator('[data-export-download]');
			await expect(link).toHaveAttribute('download', /\.wav$/u);
			const bytes = Buffer.from(await readDownloadBytes(page, link));
			expect(bytes.toString('ascii', 0, 4)).toBe('RIFF');
			expect(bytes.readUInt16LE(20)).toBe(formatTag);
			expect(bytes.readUInt16LE(34)).toBe(bitDepth);
		});
	}

	test('E-AC-3 exports and reimports through the built-in codec', async ({ page }) => {
		await disableNativeSavePicker(page);
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [createWavFixture({
			name: 'source.wav', frequency: 330, duration: 0.5, channelAmplitudes: [0.3, 0.1],
		})]);
		const dialog = await openExportDialog(page, editor);
		await chooseDropdown(page, dialog.locator('[data-export-field="format"]'), 'E-AC-3');
		await dialog.getByRole('button', { name: 'Export', exact: true }).click();
		const link = dialog.locator('[data-export-download]');
		await expect(link).toHaveAttribute('download', /\.eac3$/u, { timeout: 20_000 });
		const bytes = await readDownloadBytes(page, link);
		expect([...bytes.subarray(0, 2)]).toEqual([0x0b, 0x77]);
		await dialog.getByRole('button', { name: 'Close', exact: true }).first().click();
		await expect(dialog).toBeHidden();
		await importFiles(editor, [{ name: 'delivered.eac3', mimeType: 'audio/eac3', buffer: Buffer.from(bytes) }]);
		await expect(clipByName(editor, 'delivered.eac3')).toBeVisible();
		const peaks = await sourcePeakChannels(page, 'delivered.eac3');
		expect(peaks.channelCount).toBe(2);
		expect(peaks.channels[0].maximum).toBeGreaterThan(0.2);
		expect(peaks.channels[1].maximum).toBeGreaterThan(0.05);
	});

	test('selecting AC-3 keeps an already supported output sample rate', async ({ page }) => {
		await disableNativeSavePicker(page);
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [createWavFixture({ name: 'ac3-source.wav' })]);
		const dialog = await openExportDialog(page, editor);
		const rate = dialog.getByRole('spinbutton');
		await rate.fill('44100');
		await rate.blur();
		await chooseExportFormat(page, dialog, 'AC-3');
		await expect(rate).toHaveValue('44100');
		await dialog.getByRole('button', { name: 'Export', exact: true }).click();
		const link = dialog.locator('[data-export-download]');
		await expect(link).toHaveAttribute('download', /\.ac3$/u);
		const bytes = await readDownloadBytes(page, link);
		expect(bytes[4] >> 6).toBe(1);
	});

	test('AMR-WB exports with the built-in mono speech codec', async ({ page }) => {
		await disableNativeSavePicker(page);
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [createWavFixture({
			name: 'speech.wav', frequency: 330, duration: 0.4, channelAmplitudes: [0.3, 0.1],
		})]);
		const dialog = await openExportDialog(page, editor);
		await chooseDropdown(page, dialog.getByRole('group', { name: 'Format', exact: true }), 'AMR');
		await chooseDropdown(page, dialog.getByRole('group', { name: 'AMR mode', exact: true }), 'AMR-WB');
		await expect(dialog.getByRole('spinbutton')).toHaveValue('16000');
		await expect(dialog.getByRole('radio', { name: 'Mono', exact: true })).toBeChecked();
		await dialog.getByRole('button', { name: 'Export', exact: true }).click();
		const link = dialog.locator('[data-export-download]');
		await expect(link).toHaveAttribute('download', /\.awb$/u, { timeout: 20_000 });
		const bytes = await readDownloadBytes(page, link);
		expect(Buffer.from(bytes.subarray(0, 9)).toString('ascii')).toBe('#!AMR-WB\n');
	});

	test('G.722 can route a custom mono output before export', async ({ page }) => {
		await disableNativeSavePicker(page);
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [createWavFixture({
			name: 'two-channels.wav', frequency: 400, channelAmplitudes: [0.3, 0.1],
		})]);
		const dialog = await openExportDialog(page, editor);
		await chooseDropdown(page, dialog.getByRole('group', { name: 'Format', exact: true }), 'Telephony');
		await expect(dialog.getByRole('button', { name: 'Telephony codec: G.722', exact: true })).toBeVisible();
		await expect(dialog.getByRole('radio', { name: 'Stereo', exact: true })).toBeDisabled();
		await dialog.getByRole('radio', { name: 'Custom channel mapping' }).check();
		const exportButton = dialog.getByRole('button', { name: 'Export', exact: true });
		await expect(exportButton).toBeDisabled();
		await chooseCustomChannelMapping(page, dialog, { outputs: 1, routes: (input) => input === 0 });
		await expect(exportButton).toBeEnabled();
		await exportButton.click();
		const link = dialog.locator('[data-export-download]');
		await expect(link).toHaveAttribute('download', /\.g722$/u);
		const bytes = await readDownloadBytes(page, link);
		expect(bytes.byteLength).toBeGreaterThan(0);
	});

	test('refuses AAC export clearly when the browser has no audio encoder', async ({ page }) => {
		await page.addInitScript(() => { globalThis.AudioEncoder = undefined; });
		await disableNativeSavePicker(page);
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [createWavFixture({ name: 'aac.wav', frequency: 330 })]);
		const dialog = await openExportDialog(page, editor);
		await chooseDropdown(page, dialog.getByRole('group', { name: 'Format', exact: true }), 'AAC');
		await dialog.getByRole('button', { name: 'Export', exact: true }).click();
		await expect(page.locator('[data-editor-toast="workspace-status-error"]'))
			.toContainText('This browser does not provide WebCodecs AAC encoding.');
		await expect(dialog.locator('[data-export-download]')).toBeHidden();
	});
	for (const [label, extension, signature] of FORMATS) {
		test(`${label} downloads decodable stereo audio with the expected levels`, async ({ page }) => {
			test.setTimeout(60000);
			await disableNativeSavePicker(page);
			const errors = collectClientErrors(page);
			const editor = await bootEditor(page, '/embed/en/');
			await importFiles(editor, [createWavFixture({ name: 'export-source.wav', frequency: 330,
				duration: 0.5, channelAmplitudes: [0.3, 0.1] })]);
			const dialog = await openExportDialog(page, editor);
			await chooseExportFormat(page, dialog, label);
			if (label === 'BW64 / ADM') {
				await dialog.getByRole('button', { name: 'Metadata', exact: true }).click();
				const metadata = page.getByRole('dialog', { name: 'Metadata', exact: true });
				await metadata.getByRole('tab', { name: 'ADM', exact: true }).click();
				await metadata.getByRole('button', { name: 'Enable ADM', exact: true }).click();
				await metadata.getByRole('button', { name: /^Done\.?$/ }).click();
			}
			await dialog.getByRole('button', { name: 'Export', exact: true }).click();
			const link = dialog.locator('[data-export-download]');
			await expect(link).toBeVisible({ timeout: 20000 });
			await expect(link).toHaveAttribute('download', new RegExp(`\\.${extension}$`, 'i'));
			const bytes = await readDownloadBytes(page, link);
			expect(bytes.length).toBeGreaterThan(256);
			if (signature) expect(Buffer.from(bytes.subarray(0, 4)).toString('ascii')).toBe(signature);
			else if (extension === 'wma') expect(Buffer.from(bytes.subarray(0, 16)).toString('hex')).toBe('3026b2758e66cf11a6d900aa0062ce6c');
			else expect(Buffer.from(bytes).subarray(0, 3).toString('ascii') === 'ID3'
				|| (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)).toBe(true);
			if (label === 'Broadcast WAV (BWF)') expect(Buffer.from(bytes).includes(Buffer.from('bext'))).toBe(true);
			if (label === 'BW64 / ADM') expect(Buffer.from(bytes).includes(Buffer.from('ds64'))).toBe(true);
			await dialog.getByRole('button', { name: 'Close', exact: true }).first().click();
			await expect(dialog).toBeHidden();
			const name = `delivered.${extension}`;
			await importFiles(editor, [{ name, mimeType: ({ wav: 'audio/wav', aiff: 'audio/aiff', mp3: 'audio/mpeg', mp2: 'audio/mpeg', flac: 'audio/flac', ogg: 'audio/ogg', opus: 'audio/ogg', wv: 'audio/x-wavpack', wma: 'audio/x-ms-wma' })[extension], buffer: Buffer.from(bytes) }]);
			await expect(clipByName(editor, name)).toBeVisible();
			await expect(editor).toHaveAttribute('data-clip-count', '2');
			const peaks = await sourcePeakChannels(page, name);
			expect(peaks.channelCount).toBe(2);
			expect(peaks.channels[0].maximum).toBeGreaterThan(0.2);
			expect(peaks.channels[0].maximum).toBeLessThan(0.4);
			expect(peaks.channels[0].minimum).toBeLessThan(-0.2);
			expect(peaks.channels[1].maximum).toBeGreaterThan(0.05);
			expect(peaks.channels[1].maximum).toBeLessThan(0.2);
			expect(errors).toEqual([]);
		});
	}
});

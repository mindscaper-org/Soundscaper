/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test, toneA } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseCommandAction, chooseDropdown, chooseFileAction, importFiles, openExportDialog } from './audio-editor-test-helpers.js';
import { chooseExportFormat } from './helpers/export-format-selection.js';
import { installDesktopSpeedWarmupManifest } from './helpers/desktop-speed-warmup-fixture.js';
import { nativeVideoAudioTailFixture } from '../helpers/native-video-audio-tail-fixture.ts';
import { encodeWav } from '../../src/common/editor/wav.js';
import { videoRetimePreviewMedia } from './fixtures/video-retime-preview-media.js';

async function installCodecBridge(page, mode, convertedMovieBytes = 0) {
	await installDesktopSpeedWarmupManifest(page);
	await page.addInitScript(({ mode, convertedMovieBytes }) => {
		const state = { installed: mode !== 'missing', installations: 0, queries: [], reads: [], mode };
		globalThis.__exportCodecFixture = state;
		const status = () => ({
			state: state.installed ? 'ready' : 'unconfigured', canInstall: true,
			location: state.installed ? '/usr/bin/ffmpeg' : null, detail: '',
		});
		Object.defineProperty(globalThis, 'soundscaperDesktop', { configurable: true, value: { v1: {
			chooseFiles: async ({ purpose }) => purpose === 'cineform' && convertedMovieBytes ? [{
				id: 'f'.repeat(64), name: 'CineForm ingest.mp4', mimeType: 'video/mp4',
				url: `${location.origin}/__cineform-import.mp4`, size: convertedMovieBytes,
				readProfile: 'materialized-v1', lastModified: 1,
			}] : [],
			releaseRead: async id => { state.reads.push(id); return true; },
			getDesktopVideoExportCapabilities: async () => ({ schemaVersion: 1, formats: Object.fromEntries(
				['mp4', 'webm', 'mov', 'cineform'].map(format => {
					const available = state.installed && !(state.mode === 'unsupported' && format === 'mov');
					return [format, { available, provider: available ? 'external-ffmpeg' : null,
						reason: available ? null : 'The configured FFmpeg does not expose the MOV muxer.' }];
				}),
			) }),
			getExternalFfmpegStatus: async () => status(),
			installExternalFfmpeg: async () => { state.installations += 1; state.installed = true; return status(); },
			getDesktopAudioCodecCapabilities: async query => {
				state.queries.push(query);
				if (state.mode === 'probe-failed') throw new Error('Invalid desktop audio codec capability response');
				return { schemaVersion: 2, capabilities: query.operations.map(tuple => {
					if (tuple.format === 'mp3' && ![8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000].includes(tuple.sampleRate)) {
						return { ...tuple, available: false, provider: null, reason: 'unsupported-settings' };
					}
					const bundled = ['amr-nb', 'amr-wb', 'he-aac-m4a'].includes(tuple.format);
					const unavailable = !bundled && (!state.installed || (state.mode === 'unsupported' && tuple.format === 'flac'));
					return { ...tuple, available: !unavailable, provider: unavailable ? null : 'bundled',
						reason: !unavailable ? null : state.installed ? 'unsupported-by-configured-ffmpeg' : 'configure-external-ffmpeg',
						...(state.mode === 'unsupported' && tuple.format === 'flac' ? { missingCapabilities: ['encoder:flac'] } : {}),
					};
				}) };
			},
		} } });
	}, { mode, convertedMovieBytes });
}

async function setCodecFixtureMode(page, mode) {
	await page.evaluate(mode => { globalThis.__exportCodecFixture.mode = mode; }, mode);
}

test('desktop saves Raw (headerless) through the native file chooser without FFmpeg', async ({ page }) => {
	await installDesktopSpeedWarmupManifest(page);
	await page.addInitScript(() => {
		const fixture = { name: '', bytes: [], finished: false };
		globalThis.__rawDesktopSave = fixture;
		Object.defineProperty(globalThis, 'soundscaperDesktop', { configurable: true, value: { v1: {
			chooseFiles: async () => [],
			chooseSaveTarget: async ({ suggestedName }) => {
				fixture.name = suggestedName;
				return { id: 'a'.repeat(64), name: suggestedName };
			},
			beginWrite: async () => ({ writeId: 'b'.repeat(64), chunkSize: 64 * 1024 }),
			writeChunk: async ({ offset, bytes }) => {
				fixture.bytes.push(...new Uint8Array(bytes));
				return { nextOffset: offset + bytes.byteLength };
			},
			finishWrite: async () => {
				fixture.finished = true;
				return { byteLength: fixture.bytes.length };
			},
		} } });
	});
	const editor = await bootEditor(page, '/embed/en/');
	await importFiles(editor, [toneA]);
	const dialog = await openExportDialog(page, editor);
	await chooseExportFormat(page, dialog, 'Raw (headerless)');
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	await expect.poll(() => page.evaluate(() => globalThis.__rawDesktopSave.finished)).toBe(true);
	const saved = await page.evaluate(() => globalThis.__rawDesktopSave);
	expect(saved.name).toMatch(/\.raw$/u);
	expect(saved.bytes.some(value => value > 0)).toBe(true);
	expect(Buffer.from(saved.bytes.slice(0, 4)).toString('ascii')).not.toBe('RIFF');
});

test("MP4 picture fallback enables MOV with bundled audio after explicit installation", async ({ page }) => {
	const caseTimeout = test.info().timeout;
	await installCodecBridge(page, 'missing');
	await page.addInitScript(() => Object.defineProperty(globalThis, 'VideoEncoder', { value: undefined, configurable: true }));
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await importFiles(editor, [videoRetimePreviewMedia.file, toneA]);
	const dialog = await openExportDialog(page, editor);
	await test.step("MP4 picture fallback enables MOV with bundled audio after explicit installation", async () => {
		await chooseDropdown(page, dialog.locator('[data-export-field="format"]'), 'MOV video');
		const dependency = page.getByRole('alertdialog', { name: 'FFmpeg is not installed', exact: true });
		await expect(dependency).toContainText('MOV video export requires FFmpeg');
		await expect.poll(() => page.evaluate(() => globalThis.__exportCodecFixture.installations)).toBe(0);
		await dependency.getByRole('button', { name: 'Install FFmpeg', exact: true }).click();
		await expect(dependency).toHaveCount(0);
		await expect(dialog.locator('[data-export-field="format"]').getByRole('button')).toContainText('MOV video');
		await expect(dialog.getByRole('button', { name: 'Export', exact: true })).toBeEnabled();
	}, { timeout: caseTimeout });
	await test.step("MOV uses MP4 picture encoding when the configured FFmpeg lacks the MOV muxer", async () => {
		await chooseDropdown(page, dialog.locator('[data-export-field="format"]'), 'MP4 video');
		await expect(dialog.getByRole('button', { name: 'Export', exact: true })).toBeEnabled();
		await setCodecFixtureMode(page, 'unsupported');
		await chooseDropdown(page, dialog.locator('[data-export-field="format"]'), 'MOV video');
		await expect(dialog.getByRole('button', { name: 'Export', exact: true })).toBeEnabled();
	}, { timeout: caseTimeout });
});

test('desktop MP4 and MOV choose bundled AAC-LC by default and can select AC-3', async ({ page }) => {
	await installCodecBridge(page, 'ready');
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await importFiles(editor, [videoRetimePreviewMedia.file, toneA]);
	const dialog = await openExportDialog(page, editor);
	const format = dialog.locator('[data-export-field="format"]');
	const codec = dialog.getByRole('group', { name: 'Audio codec', exact: true });
	await chooseDropdown(page, format, 'MP4 video');
	await expect(codec.getByRole('button')).toContainText('AAC-LC');
	await expect.poll(() => page.evaluate(() => globalThis.__exportCodecFixture.queries.at(-1)?.operations[0]?.format)).toBe('aac-m4a');
	await chooseDropdown(page, codec, 'AC-3');
	await expect.poll(() => page.evaluate(() => globalThis.__exportCodecFixture.queries.at(-1)?.operations[0]?.format)).toBe('ac3');
	await chooseDropdown(page, format, 'MOV video');
	await expect(codec.getByRole('button')).toContainText('AC-3');
	await chooseDropdown(page, codec, 'AAC-LC');
	await expect.poll(() => page.evaluate(() => globalThis.__exportCodecFixture.queries.at(-1)?.operations[0]?.format)).toBe('aac-m4a');
	await chooseDropdown(page, format, 'WebM video');
	await expect(codec).toHaveCount(0);
});

test('desktop HE-AAC v1 export offers the admitted M4A settings without FFmpeg', async ({ page }) => {
	await installCodecBridge(page, 'missing');
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await importFiles(editor, [toneA]);
	const dialog = await openExportDialog(page, editor);
	await chooseDropdown(page, dialog.getByRole('group', { name: 'Format', exact: true }), 'AAC');
	const dependency = page.getByRole('alertdialog', { name: 'FFmpeg is not installed', exact: true });
	await dependency.getByRole('button', { name: 'Close', exact: true }).last().click();
	await chooseDropdown(page, dialog.getByRole('group', { name: 'AAC mode', exact: true }), 'HE-AAC v1 / M4A');
	const bitrate = dialog.getByRole('group', { name: 'Quality', exact: true });
	await expect(bitrate.getByRole('button')).toContainText('48 kbps');
	await expect(dialog.getByRole('button', { name: 'Export', exact: true })).toBeEnabled();
	await chooseDropdown(page, bitrate, '64 kbps');
	await expect.poll(() => page.evaluate(() => globalThis.__exportCodecFixture.queries.at(-1)?.operations[0]?.settings)).toEqual({ bitrateKbps: 64 });
	await expect.poll(() => page.evaluate(() => globalThis.__exportCodecFixture.installations)).toBe(0);
});

test('desktop CineForm menu imports the converted copy and exposes the MOV delivery', async ({ page }) => {
	const copy = nativeVideoAudioTailFixture(2);
	await page.route('**/__cineform-import.mp4', route => route.fulfill({ contentType: 'video/mp4', body: copy }));
	await installCodecBridge(page, 'ready', copy.byteLength);
	const editor = await bootEditor(page, '/framescaper/embed/en/', { showProjectBin: false });
	await chooseCommandAction(page, editor, 'File', 'Import CineForm as MP4');
	await expect(editor).toHaveAttribute('data-clip-count', '2');
	await expect.poll(() => page.evaluate(() => globalThis.__exportCodecFixture.reads)).toEqual(['f'.repeat(64)]);
	const dialog = await openExportDialog(page, editor, { label: 'Export video' });
	await chooseDropdown(page, dialog.locator('[data-export-field="format"]'), 'CFHD (MOV)');
	await expect(dialog.getByRole('button', { name: 'Export', exact: true })).toBeEnabled();
});

test('the browser export dialog hides the desktop MOV and SD2 choices', async ({ page }) => {
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await importFiles(editor, [videoRetimePreviewMedia.file]);
	const dialog = await openExportDialog(page, editor);
	await dialog.locator('[data-export-field="format"]').getByRole('button').click();
	await expect(page.getByRole('option', { name: 'MP4 video', exact: true })).toBeVisible();
	await expect(page.getByRole('option', { name: 'MOV video', exact: true })).toHaveCount(0);
	await expect(page.getByRole('option', { name: 'CFHD (MOV)', exact: true })).toHaveCount(0);
	await expect(page.getByRole('option', { name: 'HE-AAC v1 / M4A', exact: true })).toHaveCount(0);
	await page.getByRole('option', { name: 'Uncompressed audio', exact: true }).click();
	await dialog.getByRole('group', { name: 'Header', exact: true }).getByRole('button').click();
	await expect(page.getByRole('option', { name: 'WAV', exact: true })).toBeVisible();
	await expect(page.getByRole('option', { name: 'Sound Designer II (SD2)', exact: true })).toHaveCount(0);
});

test("all audio formats remain visible and missing FFmpeg can be installed from selection", async ({ page }) => {
	const caseTimeout = test.info().timeout;
	await installCodecBridge(page, 'missing');
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await importFiles(editor, [toneA]);
	const dialog = await openExportDialog(page, editor);
	await test.step("all audio formats remain visible and missing FFmpeg can be installed from selection", async () => {
		await expect(dialog.getByText(/Configure FFmpeg/u)).toHaveCount(0);
		const formats = dialog.locator('[data-export-field="format"]');
		await formats.getByRole('button').click();
		for (const name of ['Uncompressed audio', 'FLAC', 'MP3', 'Ogg Vorbis', 'Opus', 'WavPack', 'Monkey’s Audio (APE)', 'MP2', 'AAC']) {
			await expect(page.getByRole('option', { name, exact: true })).toBeVisible();
		}
		await page.getByRole('option', { name: 'Monkey’s Audio (APE)', exact: true }).click();
		await expect(dialog.getByRole('button', { name: 'Export', exact: true })).toBeEnabled();
		await expect(page.getByRole('alertdialog')).toHaveCount(0);
		await formats.getByRole('button').click();
		await page.getByRole('option', { name: 'AAC', exact: true }).click();
		const dependency = page.getByRole('alertdialog', { name: 'FFmpeg is not installed', exact: true });
		await expect(dependency).toContainText('AAC / M4A export requires FFmpeg');
		await expect.poll(() => page.evaluate(() => globalThis.__exportCodecFixture.installations)).toBe(0);
		await dependency.getByRole('button', { name: 'Install FFmpeg', exact: true }).click();
		await expect(dependency).toHaveCount(0);
		await expect(formats.getByRole('button', { name: 'Format: AAC', exact: true })).toBeVisible();
		await expect(dialog.getByRole('button', { name: 'Export', exact: true })).toBeEnabled();
		await expect.poll(() => page.evaluate(() => globalThis.__exportCodecFixture.installations)).toBe(1);
	}, { timeout: caseTimeout });
	await test.step("an installed FFmpeg reports the missing encoder on selection without hiding formats", async () => {
		await setCodecFixtureMode(page, 'unsupported');
		await chooseDropdown(page, dialog.locator('[data-export-field="format"]'), 'FLAC');
		const problem = page.getByRole('alertdialog', { name: 'FLAC export unavailable', exact: true });
		await expect(problem).toContainText('encoder:flac');
		await expect(problem.getByRole('button', { name: 'Install FFmpeg' })).toHaveCount(0);
		await problem.getByRole('button', { name: 'Close', exact: true }).last().click();
		await expect(dialog.getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
		await chooseDropdown(page, dialog.locator('[data-export-field="format"]'), 'MP3');
		await expect(dialog.getByRole('button', { name: 'Export', exact: true })).toBeEnabled();
		await expect(page.getByRole('alertdialog')).toHaveCount(0);
		await expect.poll(() => page.evaluate(() => globalThis.__exportCodecFixture.queries.at(-1).operations[0].settings)).toEqual({ preset: 2 });
	}, { timeout: caseTimeout });
	await test.step("a codec bridge failure reports its actual error without claiming FFmpeg is missing", async () => {
		await setCodecFixtureMode(page, 'probe-failed');
		await chooseDropdown(page, dialog.locator('[data-export-field="format"]'), 'Opus');
		const problem = page.getByRole('alertdialog', { name: 'Opus export unavailable', exact: true });
		await expect(problem).toContainText('Invalid desktop audio codec capability response');
		await expect(problem.getByRole('button', { name: 'Install FFmpeg' })).toHaveCount(0);
		await problem.getByRole('button', { name: 'Close', exact: true }).last().click();
		await chooseExportFormat(page, dialog, 'WAV');
		await expect(dialog.getByRole('button', { name: 'Export', exact: true })).toBeEnabled();
	}, { timeout: caseTimeout });
	await test.step("editing the sample rate does not interrupt typing with a capability error", async () => {
		await setCodecFixtureMode(page, 'available');
		await chooseDropdown(page, dialog.locator('[data-export-field="format"]'), 'MP3');
		const rate = dialog.getByRole('spinbutton');
		await rate.fill('');
		await rate.pressSequentially('96000');
		await expect(page.getByRole('alertdialog')).toHaveCount(0);
		await rate.press('Tab');
		const problem = page.getByRole('alertdialog', { name: 'MP3 export unavailable', exact: true });
		await expect(problem).toContainText('96000 Hz');
		await problem.getByRole('button', { name: 'Close', exact: true }).last().click();
		await rate.fill('48000');
		await rate.press('Tab');
		await expect(dialog.getByRole('button', { name: 'Export', exact: true })).toBeEnabled();
	}, { timeout: caseTimeout });
	await test.step("desktop MP3 and M4A mixed exports offer opt-in embedded label chapters", async () => {
		await chooseExportFormat(page, dialog, 'WAV');
		await dialog.getByRole('button', { name: 'Close', exact: true }).first().click();
		await expect(dialog).toBeHidden();
		await chooseCommandAction(page, editor, 'Edit', 'Add label');
		const title = editor.getByRole('textbox', { name: /^Edit labels:/u });
		await title.fill('Opening chapter');
		await title.press('Enter');
		const chapterDialog = await openExportDialog(page, editor);
		const chapters = chapterDialog.getByRole('checkbox', { name: 'Embed chapters', exact: true });
		await expect(chapters).not.toBeChecked();
		await chooseDropdown(page, chapterDialog.locator('[data-export-field="format"]'), 'MP3');
		await expect(chapters).not.toBeChecked();
		await chapters.check();
		await chooseDropdown(page, chapterDialog.getByRole('group', { name: 'Format', exact: true }), 'AAC');
		await expect(chapters).toBeChecked();
		await chooseDropdown(page, chapterDialog.locator('[data-export-field="output"]'), 'Individual stems (split by tracks)');
		await expect(chapters).toHaveCount(0);
	}, { timeout: caseTimeout });
});

test('desktop AMR export uses mono, native clocks and exact fractional speech bitrates', async ({ page }) => {
	await installCodecBridge(page, 'missing');
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await importFiles(editor, [toneA]);
	const dialog = await openExportDialog(page, editor);
	await chooseDropdown(page, dialog.getByRole('group', { name: 'Format', exact: true }), 'AMR');
	const mode = dialog.getByRole('group', { name: 'AMR mode', exact: true });
	const rate = dialog.getByRole('spinbutton', { name: 'Sample Rate', exact: false });
	const quality = dialog.getByRole('group', { name: 'Quality', exact: true });
	for (const [label, id, sampleRate, bitRate] of [
		['AMR-NB', 'amr-nb', 8000, 4.75], ['AMR-WB', 'amr-wb', 16000, 8.85],
	]) {
		await chooseDropdown(page, mode, label);
		await expect(rate).toHaveValue(String(sampleRate));
		await chooseDropdown(page, quality, `${bitRate} kbps`);
		await expect.poll(() => page.evaluate(() => globalThis.__exportCodecFixture.queries.at(-1)?.operations[0])).toEqual({
			operation: 'audio-encode', format: id, channelCount: 1, sampleRate, settings: { bitrateKbps: bitRate },
		});
		await expect(dialog.getByRole('button', { name: 'Export', exact: true })).toBeEnabled();
	}
	await expect(page.getByRole('alertdialog')).toHaveCount(0);
});

test('desktop imports an SD2 selection and sends its mix to the SD2 save target', async ({ page }) => {
	const pcm = Buffer.from(encodeWav([new Float32Array(4800).fill(0.25)], { sampleRate: 48_000, bitDepth: 16, dither: 'none' }));
	await page.route('**/__sd2-converted.wav', route => route.fulfill({ contentType: 'audio/wav', body: pcm }));
	await installDesktopSpeedWarmupManifest(page);
	await page.addInitScript(size => {
		const state = { imports: [], save: null, signature: '', size: null, bytes: 0, committed: false };
		globalThis.__sd2Fixture = state;
		Object.defineProperty(globalThis, 'soundscaperDesktop', { value: { v1: {
			chooseFiles: async request => {
				state.imports.push(request.purpose);
				return [{ id: 'a'.repeat(64), name: 'Source.sd2', mimeType: 'audio/wav', size, lastModified: 1,
					url: `${location.origin}/__sd2-converted.wav`, readProfile: 'materialized-v1' }];
			},
			releaseRead: async () => true,
			chooseSaveTarget: async request => {
				state.save = request;
				return { id: 'b'.repeat(48), name: request.suggestedName };
			},
			beginWrite: async ({ size: length }) => {
				state.size = length;
				return { writeId: 'c'.repeat(32), chunkSize: 1024 * 1024 };
			},
			writeChunk: async ({ offset, bytes }) => {
				if (offset === 0) state.signature = String.fromCharCode(...bytes.slice(0, 4));
				state.bytes = offset + bytes.byteLength;
				return { nextOffset: state.bytes };
			},
			finishWrite: async () => {
				state.committed = true;
				return { byteLength: state.bytes };
			},
			abortWrite: async () => true,
		} } });
	}, pcm.length);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await chooseFileAction(page, editor, 'Import');
	await expect(editor).toHaveAttribute('data-clip-count', '1');
	const dialog = await openExportDialog(page, editor);
	await chooseDropdown(page, dialog.getByRole('group', { name: 'Header', exact: true }), 'Sound Designer II (SD2)');
	await chooseDropdown(page, dialog.getByRole('group', { name: 'Encoding', exact: true }), '16-bit PCM');
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	await expect.poll(() => page.evaluate(() => globalThis.__sd2Fixture.committed)).toBe(true);
	const result = await page.evaluate(() => globalThis.__sd2Fixture);
	expect(result.save).toMatchObject({ purpose: 'audio-sd2', suggestedName: /\.sd2$/u });
	expect(result.imports).toHaveLength(1);
	expect(result.signature).toBe('RIFF');
	expect(result.bytes).toBe(result.size);
});

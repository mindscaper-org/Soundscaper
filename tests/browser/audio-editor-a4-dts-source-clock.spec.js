/* SPDX-License-Identifier: AGPL-3.0-only */
import { strFromU8, unzipSync } from 'fflate';
import { inspectWavBlobPcm } from '../../src/common/editor/wav-import.js';
import { nativeDtsFixture } from '../helpers/dts-native-audio-fixture.ts';
import { readWavePcm } from '../helpers/read-wave-pcm.ts';
import { expect, test } from './audio-editor-test-fixtures.js';
import {
	bootEditor, chooseDropdown, chooseExportProjectFileAction, disableNativeSavePicker,
	downloadBytes, openExportDialog, readDownloadBytes,
} from './audio-editor-test-helpers.js';

test('DTS retains 48 kHz source PCM on a 44.1 kHz output device', async ({ page }) => {
	await page.addInitScript(() => {
		const Native = globalThis.AudioContext;
		globalThis.AudioContext = class extends Native {
			constructor(options) { super({ ...options, sampleRate: options?.sampleRate ?? 44_100 }); }
		};
	});
	const file = nativeDtsFixture();
	await disableNativeSavePicker(page); const editor = await bootEditor(page, '/embed/en/');
	const expected = await page.evaluate(async bytes => {
		try {
			const decoded = await new OfflineAudioContext(2, 1, 48_000).decodeAudioData(Uint8Array.from(bytes).buffer);
			return Array.from({ length: decoded.numberOfChannels }, (_, channel) => [...decoded.getChannelData(channel)]);
		} catch { return null; }
	}, [...new Uint8Array(await file.arrayBuffer())]);
	await editor.locator('[data-import-input]').setInputFiles({ name: file.name, mimeType: file.type, buffer: Buffer.from(await file.arrayBuffer()) });
	await expect(editor).toHaveAttribute('data-clip-count', '1', { timeout: 10_000 });
	await expect(editor).not.toHaveAttribute('data-edit-block-reason', 'importing');
	const saving = page.waitForEvent('download'); await chooseExportProjectFileAction(page, editor);
	const entries = unzipSync(await downloadBytes(await saving)), project = JSON.parse(strFromU8(entries['project.json']));
	expect(project.sources[0]).toMatchObject({ sampleRate: 48_000, frameCount: 5120, channelCount: 2 });
	const pcm = Buffer.from(entries[`audio/${project.sources[0].id}.f32c`]);
	const archived = [0, 1].map(channel => Float32Array.from({ length: 5120 }, (_, frame) =>
		pcm.readFloatLE(4 + (channel * 5120 + frame) * 4)));
	for (const [channel, samples] of archived.entries()) {
		expect(Math.max(...samples.map(Math.abs))).toBeGreaterThan(0.01);
		if (!expected) continue;
		expect(expected[channel]).toHaveLength(samples.length);
		// Native and bundled DTS decoders can round the same signal differently.
		const difference = samples.map((sample, frame) => Math.abs(sample - expected[channel][frame]));
		expect(Math.max(...difference)).toBeLessThan(1 / 4096);
	}
	const dialog = await openExportDialog(page, editor);
	await chooseDropdown(page, dialog.locator('[data-export-field="bitDepth"]'), '32-bit Float');
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	const link = dialog.locator('[data-export-download]'); await expect(link).toBeVisible({ timeout: 20_000 });
	const wave = await readDownloadBytes(page, link), descriptor = await inspectWavBlobPcm(new Blob([wave]));
	expect(descriptor).toMatchObject({ sampleRate: 48_000, frameCount: 5120, channelCount: 2 });
	const { channels: rendered } = readWavePcm(wave);
	for (let channel = 0; channel < 2; channel++) {
		let error = 0;
		for (let frame = 1000; frame < 4500; frame++) error = Math.max(error, Math.abs(rendered[channel][frame] - archived[channel][frame]));
		expect(error).toBeLessThan(1e-6);
	}
});

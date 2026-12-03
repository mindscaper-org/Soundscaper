/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseCommandAction } from './audio-editor-test-helpers.js';

test('desktop raw import sends an explicit VOX sample rate and publishes a decoded clip', async ({ page }) => {
	await page.addInitScript(() => {
		const operationId = `desktop-audio-stream-${'a'.repeat(32)}`;
		let received = 0;
		let plan;
		globalThis.sndfileCommands = [];
		Object.defineProperty(globalThis, 'soundscaperDesktop', {
			configurable: true,
			value: { v1: { async runDesktopAudioCodecStreamCommand(command) {
				globalThis.sndfileCommands.push(command.type === 'begin-vox-decode' ? command : { type: command.type });
				if (command.type === 'begin-vox-decode') {
					plan = command.plan;
					return { operationId };
				}
				if (command.type === 'write') {
					received += command.bytes.byteLength;
					return { offset: received };
				}
				if (command.type === 'execute') return { byteLength: plan.maximumOutputBytes };
				if (command.type === 'delete') return true;
				const dataBytes = received * 4;
				const bytes = new Uint8Array(44 + dataBytes);
				const view = new DataView(bytes.buffer);
				const ascii = new TextEncoder();
				bytes.set(ascii.encode('RIFF'));
				view.setUint32(4, bytes.length - 8, true);
				bytes.set(ascii.encode('WAVEfmt '), 8);
				view.setUint32(16, 16, true);
				view.setUint16(20, 1, true);
				view.setUint16(22, 1, true);
				view.setUint32(24, plan.voxSampleRate, true);
				view.setUint32(28, plan.voxSampleRate * 2, true);
				view.setUint16(32, 2, true);
				view.setUint16(34, 16, true);
				bytes.set(ascii.encode('data'), 36);
				view.setUint32(40, dataBytes, true);
				return bytes;
			} } },
		});
	});
	const editor = await bootEditor(page, '/embed/en/');
	await chooseCommandAction(page, editor, 'Tools', 'Import raw data');
	const dialog = page.getByRole('dialog', { name: 'Import raw data', exact: true });
	await dialog.getByLabel('Raw PCM file').setInputFiles({
		name: 'telephone.vox', mimeType: 'application/octet-stream', buffer: Buffer.alloc(512, 0x17),
	});
	await dialog.getByRole('combobox', { name: 'Sample format', exact: true }).selectOption({ label: 'Dialogic VOX ADPCM' });
	await expect(dialog.getByRole('spinbutton', { name: 'Channels', exact: true })).toBeDisabled();
	await expect(dialog.getByRole('button', { name: 'Detect', exact: true })).toBeDisabled();
	await dialog.getByRole('spinbutton', { name: 'Sample rate', exact: true }).fill('6000');
	await dialog.getByRole('spinbutton', { name: 'Byte offset', exact: true }).fill('1');
	await dialog.getByRole('button', { name: 'Import', exact: true }).click();
	await expect(dialog).toBeHidden();
	await expect(editor).toHaveAttribute('data-clip-count', '1');
	expect(await page.evaluate(() => globalThis.sndfileCommands)).toEqual([
		{ type: 'begin-vox-decode', plan: { schemaVersion: 1, inputBytes: 511, maximumOutputBytes: 2088, voxSampleRate: 6_000 } },
		{ type: 'write' }, { type: 'execute' }, { type: 'read' }, { type: 'delete' },
	]);
});

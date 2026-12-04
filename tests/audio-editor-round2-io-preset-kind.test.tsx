/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { validateDeliveryPreset } from '../src/common/editor/delivery-preset.ts';
import { mountedExportDialog } from './helpers/audio-editor-export-dialog-fixture.ts';
import type { ReactTestElement } from './helpers/react-test-dom.ts';

test('a selected audio preset loses its reset/export authority when the dialog changes to video', async () => {
	const fixture = await mountedExportDialog({ video: true, presets: [validateDeliveryPreset({ schemaVersion: 1, id: 'wav', label: 'My WAV', kind: 'audio', format: 'wav', settings: { sampleRate: 48_000, sampleFormat: 'int24' } })] });
	try {
		const banner = fixture.dom.one('[data-delivery-presets]');
		await fixture.click(button(banner, 'Preset: No preset'));
		const body = document.body as unknown as ReactTestElement;
		const option = body.querySelectorAll('[role="option"]').find(option => option.textContent === 'My WAV (custom)');
		assert.ok(option);
		await fixture.click(option);
		assert.match(banner.textContent, /My WAV/u);
		await fixture.chooseFormat('MP4 video');
		assert.match(banner.textContent, /No preset/u);
		assert.equal(button(banner, 'Reset preset').getAttribute('disabled'), '', 'a hidden audio preset cannot restore the video fields');
		await fixture.click(button(banner, 'More options'));
		const exportItem = body.querySelectorAll('[role="menuitem"]').find(item => item.textContent === 'Export preset');
		assert.ok(exportItem);
		assert.equal(exportItem.getAttribute('aria-disabled'), 'true', 'a displayed empty selection cannot export an old audio preset');
	} finally { await fixture.unmount(); }
});

for (const [format, family, field, mode, sampleRate] of [
	['g711-mulaw', 'Uncompressed audio', 'bitDepth', 'Encoding: G.711 μ-law', 8_000],
	['mp2-lsf', 'MP2', 'codecMode', 'MPEG version: MPEG-2', 22_050],
	['aac-adts', 'AAC', 'codecMode', 'AAC mode: AAC-LC / ADTS', 44_100],
	['g726le', 'Telephony', 'codecMode', 'Telephony codec: G.726 (little-endian)', 8_000],
	['amr-wb', 'AMR', 'codecMode', 'AMR mode: AMR-WB', 16_000],
] as const) {
	test(`a saved ${format} preset selects its encoding under ${family}`, async () => {
		const preset = validateDeliveryPreset({
			schemaVersion: 1, id: 'saved-audio', label: 'Saved audio', kind: 'audio', format,
			settings: { sampleRate, channelMapping: 'mono' },
		});
		const fixture = await mountedExportDialog({ presets: [preset] });
		try {
			await fixture.click(button(fixture.dom.one('[data-delivery-presets]'), 'Preset: No preset'));
			const body = document.body as unknown as ReactTestElement;
			const option = body.querySelectorAll('[role="option"]').find(option => option.textContent === 'Saved audio (custom)');
			assert.ok(option);
			await fixture.click(option);
			assert.ok(button(fixture.dom.one('[data-export-field="format"]'), `Format: ${family}`));
			if (format === 'g711-mulaw') assert.ok(button(fixture.dom.one('[aria-label="Header"]'), 'Header: WAV'));
			assert.ok(button(fixture.dom.one(`[data-export-field="${field}"]`), mode));
			await fixture.startExport();
			assert.equal(fixture.requests[0]?.format, format);
			assert.equal(fixture.requests[0]?.sampleRate, sampleRate);
		} finally { await fixture.unmount(); }
	});
}

function button(root: ReactTestElement, label: string): ReactTestElement {
	const found = root.querySelectorAll('button').find(element => element.getAttribute('aria-label') === label);
	assert.ok(found, `Missing ${label}`);
	return found;
}

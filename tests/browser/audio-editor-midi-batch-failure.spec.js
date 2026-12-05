/* SPDX-License-Identifier: AGPL-3.0-only */
import { expect, test, toneA } from './audio-editor-test-fixtures.js';
import { bootEditor } from './audio-editor-test-helpers.js';

// Both queue orders retain exact WAV PCM through real controller/store/archive
// custody in audio-editor-midi-refusal-archive-custody.test.ts. Keep native error recovery.
test('File Import keeps a healthy WAV after a truncated MIDI file', async ({ page }) => {
	const editor = await bootEditor(page, '/embed/en/');
	const truncatedHeader = Buffer.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0]);
	const bad = { name: 'Broken.mid', mimeType: 'audio/midi', buffer: truncatedHeader };
	await editor.locator('[data-import-input]').setInputFiles([bad, toneA]);
	await expect(editor.getByRole('alert')).toContainText('Truncated MIDI file.');
	await expect(editor).toHaveAttribute('data-clip-count', '1');
});

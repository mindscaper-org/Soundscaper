/* SPDX-License-Identifier: AGPL-3.0-only */

import { writeFile } from 'node:fs/promises';
import { createWavFixture, expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseNestedCommandAction, collectClientErrors, importFiles, seekOnRuler } from './audio-editor-test-helpers.js';
import { installLiveOutputObserver } from './helpers/live-output-observer.js';

test.use({ browserCoverage: false, bypassCSP: true });

test('Tracktion plays the distant part of audio larger than its resident media budget', async ({ page }, testInfo) => {
	test.setTimeout(90_000);
	const sampleRate = 48_000;
	const fixture = createWavFixture({ name: 'large-source.wav', frequency: 440, duration: 365, sampleRate });
	fixture.buffer.fill(0, 44, 44 + sampleRate * 90 * 4);
	const path = testInfo.outputPath(fixture.name);
	await writeFile(path, fixture.buffer);
	await installLiveOutputObserver(page, '__largeTracktionAudio');
	const errors = collectClientErrors(page);
	const editor = await bootEditor(page, '/embed/en/');
	await importFiles(editor, [path], { timeout: 30_000 });
	await chooseNestedCommandAction(page, editor, 'View', ['Zoom', 'Fit project to width']);
	await seekOnRuler(page, editor, 400);
	const playhead = editor.getByRole('slider', { name: 'Playhead', exact: true });
	await expect.poll(async () => Number(await playhead.getAttribute('aria-valuenow'))).toBeGreaterThan(sampleRate * 90);
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect(editor.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
	await expect.poll(() => page.evaluate(() => globalThis.__largeTracktionAudio.some(block => block.peak > 0.1))).toBe(true);
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();
	expect(errors).toEqual([]);
});

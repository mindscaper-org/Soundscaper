/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseCommandAction, chooseNestedCommandAction, closeWorkspacePanel,
	collectClientErrors, importFiles } from './audio-editor-test-helpers.js';
import { videoTimingProbeMedia } from './fixtures/video-timing-probe-media.js';
import { videoSourceGeometryMedia } from './fixtures/video-source-geometry-media.js';
import { hasWebGl2Capability } from './helpers/webgl2-capability.js';
import { hasDurableMediaStorageCapability } from './helpers/durable-media-storage-capability.js';
import { seekFramescaperTimecode } from './helpers/framescaper-standard-timecode.js';

test('Freeze captures the ordinary switched multicamera programme picture', async ({ page }) => {
	test.setTimeout(90_000);
	const errors = collectClientErrors(page);
	const editor = await bootEditor(page, '/framescaper/embed/en/');
	test.skip(!await page.evaluate(hasWebGl2Capability), 'Exact composited Freeze requires WebGL2.');
	test.skip(!await page.evaluate(hasDurableMediaStorageCapability, 'indexeddb-only'), 'Freeze requires IndexedDB Blob storage.');
	await chooseNestedCommandAction(page, editor, 'File', ['Project management', 'Project properties']);
	const properties = editor.locator('[data-workspace-panel="metadata"]');
	await properties.getByRole('tab', { name: 'Sequence timing', exact: true }).click();
	await properties.getByRole('combobox', { name: 'Frame rate', exact: true }).selectOption('25/1');
	await closeWorkspacePanel(editor, 'metadata');
	const media = [
		['camera-a', videoTimingProbeMedia.find(({ id }) => id === 'cfr-25fps-mp4-v1')],
		['camera-b', videoSourceGeometryMedia.find(({ id }) => id === 'geometry-anamorphic-mp4-v1')],
	];
	const cameraClip = name => page.getByRole('group', { name: `Video clip: ${name}`, exact: true });
	for (const [name, fixture] of media) {
		await importFiles(editor, [{
			name: `${name}.mp4`, mimeType: fixture.file.mimeType, buffer: Buffer.from(fixture.file.buffer),
		}]);
		await expect(cameraClip(name)).toBeVisible({ timeout: 20_000 });
	}
	const alternateTrackId = await editor.locator('[data-video-track]').filter({ has: cameraClip('camera-b') }).getAttribute('data-track-id');
	const alternateTrack = editor.locator(`[data-video-track][data-track-id="${alternateTrackId}"]`);
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	await alternateTrack.getByRole('button', { name: 'Hide video', exact: true }).press('Enter');
	await expect(alternateTrack.getByRole('button', { name: 'Show video', exact: true })).toBeVisible();
	const camera = cameraClip('camera-a');
	await camera.press('Enter');
	await seekFramescaperTimecode(page, editor, '00:00:00:10');
	const freeze = async () => {
		await chooseNestedCommandAction(page, editor, 'Effect', ['Freeze Video']);
		const dialog = page.getByRole('dialog', { name: 'Freeze Selected Video', exact: true });
		await dialog.locator('[data-framescaper-authoring-freeze]').click();
		await expect(dialog.getByRole('status')).toHaveText('Exact playhead freeze created.', { timeout: 15_000 });
		await dialog.press('Escape');
		return dialog;
	};
	await freeze();
	await expect(editor.getByRole('group', { name: 'Video clip: camera-a.mp4 Freeze', exact: true })).toHaveCount(1);
	await chooseCommandAction(page, editor, 'Edit', 'Undo');
	await expect(editor.getByRole('group', { name: 'Video clip: camera-a.mp4 Freeze', exact: true })).toHaveCount(0);
	await camera.press('Enter');
	await chooseNestedCommandAction(page, editor, 'Tracks', ['Multicamera', 'Create from video sources']);
	await expect(editor.locator('[data-status]')).toHaveAttribute('data-state', 'success');
	await chooseNestedCommandAction(page, editor, 'Tracks', ['Multicamera', 'Switch camera']);
	await expect(editor.locator('[data-status]')).toHaveAttribute('data-state', 'success');
	await expect(editor.locator('[data-video-preview]')).toHaveAttribute('data-video-preview-renderer', 'ready');
	await freeze();
	await expect(editor.getByRole('group', { name: 'Video clip: camera-b.mp4 Freeze', exact: true })).toHaveCount(1);
	await chooseCommandAction(page, editor, 'Edit', 'Undo');
	await expect(editor.getByRole('group', { name: 'Video clip: camera-b.mp4 Freeze', exact: true })).toHaveCount(0);
	await chooseCommandAction(page, editor, 'Edit', 'Redo');
	await expect(editor.getByRole('group', { name: 'Video clip: camera-b.mp4 Freeze', exact: true })).toHaveCount(1);
	expect(errors).toEqual([]);
});

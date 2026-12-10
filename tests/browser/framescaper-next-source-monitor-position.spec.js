/* SPDX-License-Identifier: AGPL-3.0-only */

import { createWavFixture, expect, test, toneA, toneB } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseCommandAction, clipByName, closeWorkspacePanel } from './audio-editor-test-helpers.js';
import { openClipProperties, openSourceMonitor as openAudioSourceMonitor } from './audio-editor-inspector-test-helpers.js';
import { pausedIntraVideoFile } from './fixtures/video-paused-preview-media.js';
import { videoPreviewBenchmarkMedia } from './fixtures/video-preview-benchmark-media.js';
import { seekFramescaperTimecode } from './helpers/framescaper-standard-timecode.js';

async function openSourceMonitor(page, file) {
	const editor = await bootEditor(page, '/framescaper/embed/en/');
	await expect(editor.getByRole('button', { name: 'Add media', exact: true }).first()).toBeEnabled();
	await editor.locator('[data-project-bin-input]').setInputFiles(file);
	const card = editor.locator('[data-project-bin-item]').first(); await expect(card).toBeVisible();
	await card.locator('[data-bin-action="source-monitor"]').click();
	const monitor = editor.locator('[data-source-monitor]');
	const video = monitor.locator('video');
	await expect.poll(() => video.evaluate(element => element.readyState)).toBeGreaterThan(1);
	return { editor, monitor, video };
}

test('source monitor position follows the playing source picture', async ({ page }) => {
	const { monitor, video } = await openSourceMonitor(page, videoPreviewBenchmarkMedia.file);
	await monitor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => video.evaluate(element => element.currentTime)).toBeGreaterThan(.5);
	// Check while this six-second source is still playing: its ended handler
	// already updates the stopped position and must not mask a frozen readout.
	await expect(monitor).not.toHaveAttribute('data-source-monitor-frame', '0', { timeout: 500 });
	await expect(monitor.getByRole('slider')).not.toHaveValue('0');
	await monitor.getByRole('button', { name: 'Pause', exact: true }).click();
	await expect(monitor.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
});

test('Source Monitor playback continues while selecting and renaming a programme track', async ({ page }) => {
	const { editor, monitor, video } = await openSourceMonitor(page, videoPreviewBenchmarkMedia.file);
	await editor.getByRole('button', { name: /^Add to timeline:/u }).click();
	const trackName = editor.locator('[data-video-track] [data-track-name]');
	const originalTrackName = await trackName.innerText();
	const sourceId = await monitor.getAttribute('data-source-monitor');
	const media = await video.elementHandle();
	await video.evaluate(element => {
		element.loop = true;
		element.addEventListener('pause', () => { element.dataset.pausedDuringEdit = 'true'; }, { once: true });
	});
	await monitor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => video.evaluate(element => element.currentTime)).toBeGreaterThan(0.25);
	await trackName.click();
	const pause = monitor.getByRole('button', { name: 'Pause', exact: true });
	await expect(pause).toBeVisible();
	const afterSelection = await video.evaluate(element => element.currentTime);
	await expect.poll(() => video.evaluate(element => element.currentTime)).not.toBe(afterSelection);

	await trackName.dblclick();
	const rename = editor.getByRole('textbox', { name: `Track name: ${originalTrackName}`, exact: true });
	await rename.fill('Programme picture');
	await rename.press('Enter');
	await expect(trackName).toHaveText('Programme picture');
	await expect(pause).toBeVisible();
	const afterRename = await video.evaluate(element => element.currentTime);
	await expect.poll(() => video.evaluate(element => element.currentTime)).not.toBe(afterRename);
	await expect(monitor).toHaveAttribute('data-source-monitor', sourceId);
	expect(await media.evaluate(element => element.isConnected)).toBe(true);
	await expect(video).not.toHaveAttribute('data-paused-during-edit', 'true');

	await pause.click();
	await expect.poll(() => video.evaluate(element => element.paused)).toBe(true);
	await expect(monitor.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
});

test('Source Monitor program actions follow the picture under the timeline playhead', async ({ page }) => {
	const { editor, monitor } = await openSourceMonitor(page, videoPreviewBenchmarkMedia.file);
	const match = monitor.getByRole('button', { name: 'Match frame', exact: true });
	const replace = monitor.getByRole('button', { name: 'Replace', exact: true });
	await expect(match).toBeDisabled();
	await expect(replace).toBeDisabled();

	await editor.getByRole('button', { name: /^Add to timeline:/u }).click();
	await expect(match).toBeEnabled();
	await expect(replace).toBeEnabled();
	await match.click();
	await expect(monitor).toHaveAttribute('data-source-monitor-mark-in', '0');

	const bed = createWavFixture({ name: 'Audio bed.wav', frequency: 220, duration: 10, channelCount: 1 });
	await editor.locator('[data-project-bin-input]').setInputFiles(bed);
	await editor.getByRole('button', { name: 'Add to timeline: Audio bed', exact: true }).click();
	await editor.getByRole('button', { name: 'Open in source monitor: video-preview-benchmark', exact: true }).click();
	await seekFramescaperTimecode(page, editor, '00:00:08:00');
	await expect(match).toBeDisabled();
	await expect(replace).toBeDisabled();
	await seekFramescaperTimecode(page, editor, '00:00:01:00');
	await expect(match).toBeEnabled();
	await expect(replace).toBeEnabled();
});

test('Match frame can open its picture when the Source Monitor has no source', async ({ page }) => {
	const editor = await bootEditor(page, '/framescaper/embed/en/');
	await editor.locator('[data-project-bin-input]').setInputFiles(videoPreviewBenchmarkMedia.file);
	await editor.getByRole('button', { name: /^Add to timeline:/u }).click();
	const monitor = editor.locator('[data-source-monitor]');
	await expect(monitor).toHaveAttribute('data-source-monitor', 'empty');
	const match = monitor.getByRole('button', { name: 'Match frame', exact: true });
	await expect(match).toBeEnabled();
	await match.click();
	await expect(monitor).not.toHaveAttribute('data-source-monitor', 'empty');
	await expect(monitor).toHaveAttribute('data-source-monitor-mark-in', '0');
});

test('removing the open bin item retains its monitored picture and withdraws Replace until Undo', async ({ page }) => {
	const { editor, monitor } = await openSourceMonitor(page, videoPreviewBenchmarkMedia.file);
	const add = editor.getByRole('button', { name: 'Add to timeline: video-preview-benchmark', exact: true });
	await add.click();
	const replace = monitor.getByRole('button', { name: 'Replace', exact: true });
	await expect(replace).toBeEnabled();
	await monitor.getByRole('slider').fill('4');
	await monitor.getByRole('button', { name: 'Mark in', exact: true }).click();
	await expect(monitor).toHaveAttribute('data-source-monitor-mark-in', '4');

	await editor.getByRole('button', { name: 'More file actions: video-preview-benchmark', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Remove from Project bin', exact: true }).click();
	await expect(add).toHaveCount(0);
	await expect(editor).toHaveAttribute('data-clip-count', '1');
	await expect(monitor).toHaveAttribute('data-source-monitor-frame', '4');
	await expect(monitor).toHaveAttribute('data-source-monitor-mark-in', '4');
	await expect(replace).toBeDisabled();

	await chooseCommandAction(page, editor, 'Edit', 'Undo');
	await expect(add).toBeVisible();
	await expect(replace).toBeEnabled();
	await expect(monitor).toHaveAttribute('data-source-monitor-mark-in', '4');
});

test('opening a video source shows its picture with an audio clip still selected', async ({ page }) => {
	const editor = await bootEditor(page, '/framescaper/embed/en/');
	const camera = { ...videoPreviewBenchmarkMedia.file, name: 'Camera source.mp4' };
	const voice = { ...toneA, name: 'Voice-over.wav' };
	const alternate = { ...toneB, name: 'Alternate take.wav' };
	await editor.locator('[data-project-bin-input]').setInputFiles([voice, alternate, camera]);
	await editor.getByRole('button', { name: 'Add to timeline: Voice-over', exact: true }).click();
	await editor.getByRole('button', { name: 'Add to timeline: Alternate take', exact: true }).click();
	const clip = clipByName(editor, voice.name);
	await openAudioSourceMonitor(page, editor, clip);
	const selected = clip.locator('.clip-display');
	await expect(selected).toHaveAttribute('data-selected', 'true');

	const openCamera = editor.getByRole('button', { name: 'Open in source monitor: Camera source', exact: true });
	await openCamera.click();
	const monitor = editor.locator('[data-workspace-panel="source-monitor"]');
	await expect(monitor.getByRole('button', { name: 'Mark in', exact: true })).toBeVisible();
	await expect.poll(() => monitor.locator('video').evaluate(element => element.readyState)).toBeGreaterThan(1);
	await expect(selected).toHaveAttribute('data-selected', 'true');

	const properties = await openClipProperties(page, editor, clip, { additional: false });
	await properties.getByRole('button', { name: 'Clip in its source', exact: true }).click();
	await expect(monitor.getByRole('region', { name: 'Source waveform', exact: true })).toBeVisible();
	await expect(selected).toHaveAttribute('data-selected', 'true');
	await openCamera.click();
	await expect(monitor.getByRole('button', { name: 'Mark in', exact: true })).toBeVisible();
	await openAudioSourceMonitor(page, editor, clipByName(editor, alternate.name));
	await expect(selected).toHaveAttribute('data-selected', 'false');
});

test('opening a video source from Project Bin reveals the closed Source Monitor', async ({ page }) => {
	const { editor, monitor } = await openSourceMonitor(page, videoPreviewBenchmarkMedia.file);
	await closeWorkspacePanel(editor, 'source-monitor');
	await expect(monitor).toBeHidden();
	await editor.getByRole('button', { name: /^Open in source monitor:/u }).click();
	await expect(monitor.getByRole('button', { name: 'Mark in', exact: true })).toBeVisible();
});

test('closing the playing Source Monitor saves the picture before the next media clock event', async ({ page }) => {
	await page.addInitScript(() => document.addEventListener('timeupdate', event => {
		if (event.target instanceof HTMLVideoElement && event.target.hasAttribute('data-source-monitor-video')) event.stopPropagation();
	}, true));
	const { editor, monitor, video } = await openSourceMonitor(page, videoPreviewBenchmarkMedia.file);
	const media = await video.elementHandle();
	await video.evaluate(element => { element.playbackRate = 0.25; });
	await monitor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => video.evaluate(element => element.currentTime)).toBeGreaterThan(0.1);
	await expect.poll(() => video.evaluate(element => element.paused)).toBe(false);
	await expect(monitor).toHaveAttribute('data-source-monitor-frame', '0');

	await closeWorkspacePanel(editor, 'source-monitor');

	await expect.poll(() => media.evaluate(element => ({ attached: element.isConnected, paused: element.paused, ended: element.ended })),
		{ timeout: 2_000 }).toEqual({ attached: false, paused: true, ended: false });
	const stoppedAt = await media.evaluate(element => element.currentTime);
	await chooseCommandAction(page, editor, 'Window', 'Source monitor');
	await expect(monitor).toBeVisible();
	const resumedFrame = Number(await monitor.getAttribute('data-source-monitor-frame'));
	expect(resumedFrame).toBeGreaterThan(1);
	expect(Math.abs(resumedFrame - Math.floor(stoppedAt * videoPreviewBenchmarkMedia.frameRate))).toBeLessThanOrEqual(1);
});

test('source monitor shows the indexed picture being marked', async ({ page, browserName }) => {
	test.skip(browserName !== 'chromium', 'The all-intra H.264 witness targets Chromium picture selection.');
	const { monitor, video } = await openSourceMonitor(page, pausedIntraVideoFile);
	for (const [frame, expected] of [[1, [0, 1, 0]], [2, [0, 0, 1]], [3, [1, 1, 0]], [0, [1, 0, 0]]]) {
		await monitor.getByRole('slider').fill(String(frame));
		await expect(monitor).toHaveAttribute('data-source-monitor-frame', String(frame));
		await expect.poll(() => video.evaluate(element => {
			if (element.seeking || element.readyState < 2) return null;
			const canvas = document.createElement('canvas');
			canvas.width = element.videoWidth;
			canvas.height = element.videoHeight;
			const context = canvas.getContext('2d');
			context.drawImage(element, 0, 0);
			return [...context.getImageData(32, 32, 1, 1).data.slice(0, 3)].map(channel => Number(channel > 128));
		})).toEqual(expected);
	}
	await monitor.locator('[data-source-monitor-action="mark-in"]').click();
	await expect(monitor).toHaveAttribute('data-source-monitor-mark-in', '0');
});

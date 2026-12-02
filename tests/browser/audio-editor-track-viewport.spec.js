/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test, toneA } from './audio-editor-test-fixtures.js';
import { createAudioClip, createAudioSource, createAudioTrack } from '../../src/common/editor/project-media-factory.ts';
import { exportScapeProject, SCAPE_MIME_TYPE } from '../../src/common/editor/scape-project.js';
import { createProjectStore } from '../../src/common/editor/storage.js';
import { createSoundscaperProject } from '../../src/soundscaper/editor-project.ts';
import {
	bootEditor,
	chooseCommandAction,
	chooseDropdown,
	collectClientErrors,
	registerAudioEditorHooks,
	waitForProjectActivation,
} from './audio-editor-test-helpers.js';

const PROJECT_ID = 'browser-track-viewport-project';
const TRACK_COUNT = 200;

registerAudioEditorHooks();

test('large timelines cull distant tracks, preserve scroll geometry and reveal keyboard destinations', async ({ page }) => {
	test.setTimeout(120_000);
	const errors = collectClientErrors(page);
	await page.setViewportSize({ width: 1_200, height: 800 });
	const editor = await bootEditor(page, '/embed/en/');
	// Track creation has its own workflow coverage; open the complete project so
	// this test measures viewport behavior without rendering every growing draft.
	await editor.locator('[data-aup4-input]').setInputFiles({
		name: 'track-viewport.scape',
		mimeType: SCAPE_MIME_TYPE,
		buffer: await createTrackViewportArchive(),
	});
	await expect(editor).toHaveAttribute('data-project-id', PROJECT_ID, { timeout: 20_000 });
	await waitForProjectActivation(editor);
	await expect(editor).toHaveAttribute('data-track-count', '200');
	const timeline = editor.locator('[data-timeline]');
	const slots = editor.locator('[data-track-viewport-row]');
	await expect(slots).toHaveCount(200);
	const mounted = editor.locator('[data-track-viewport-row][data-track-mounted="true"]');
	await expect.poll(() => mounted.count()).toBeLessThan(12);
	expect(await timeline.locator('canvas').count()).toBeLessThan(18);
	const height = await slots.first().evaluate((element) => element.getBoundingClientRect().height);
	const originalScrollHeight = await timeline.evaluate((element) => element.scrollHeight);
	expect(originalScrollHeight).toBeGreaterThanOrEqual(height * 200);
	await timeline.evaluate((element) => { element.scrollTop = element.scrollHeight; });
	await expect(slots.last()).toHaveAttribute('data-track-mounted', 'true');
	await expect(slots.first()).toHaveAttribute('data-track-mounted', 'false');
	await expect(slots.last().locator('[data-track-header]')).toBeVisible();
	await expect.poll(() => mounted.count()).toBeLessThan(12);
	expect(await timeline.evaluate((element) => element.scrollHeight)).toBe(originalScrollHeight);

	// Scroll a named lightweight header into view, then use the real track's
	// keyboard route to a row that has been culled by another vertical scroll.
	await slots.first().locator('[data-track-header]').scrollIntoViewIfNeeded();
	await expect(slots.first()).toHaveAttribute('data-track-mounted', 'true');
	await slots.first().locator('.track').focus();
	await expect(slots.first().locator('.track')).toBeFocused();
	await timeline.evaluate((element) => { element.scrollTop = element.scrollHeight; });
	await expect(slots.last()).toHaveAttribute('data-track-mounted', 'true');
	await expect(slots.first()).toHaveAttribute('data-track-mounted', 'true');
	await expect(slots.nth(1)).toHaveAttribute('data-track-mounted', 'false');
	await page.keyboard.press('ArrowDown');
	await expect(slots.nth(1).locator('.track')).toBeFocused();
	await expect.poll(() => timeline.evaluate((element) => element.scrollTop)).toBeLessThan(height * 3);
	await expect(slots.last()).toHaveAttribute('data-track-mounted', 'false');

	// Native sequential focus can also enter an unmounted row through its
	// placeholder; the focus immediately transfers to the mounted track.
	await timeline.evaluate((element) => { element.scrollTop = 0; });
	await expect(slots.nth(100)).toHaveAttribute('data-track-mounted', 'false');
	await slots.nth(100).locator('.track').focus();
	await expect(slots.nth(100)).toHaveAttribute('data-track-mounted', 'true');
	await expect(slots.nth(100).locator('.track')).toBeFocused();
	await expect.poll(() => mounted.count()).toBeLessThan(12);
	expect(await timeline.evaluate((element) => element.scrollHeight)).toBe(originalScrollHeight);

	// Resize starts in the timeline's capture handler, which stops propagation
	// before a row listener can run. Keep that source alive after scrolling it
	// away, publish the new height, then release it after the pointer finishes.
	await editor.getByRole('button', { name: 'Add track', exact: true }).focus();
	await timeline.evaluate((element) => { element.scrollTop = 0; });
	await expect(slots.nth(1)).toHaveAttribute('data-track-mounted', 'true');
	const resizeSource = slots.nth(1);
	const sourceHeight = await resizeSource.evaluate((element) => element.getBoundingClientRect().height);
	const headerBox = await resizeSource.locator('[data-track-header]').boundingBox();
	expect(headerBox).not.toBeNull();
	const resizeX = headerBox.x + Math.min(30, headerBox.width / 2);
	const resizeY = headerBox.y + headerBox.height - 3;
	await page.mouse.move(resizeX, resizeY);
	await page.mouse.down();
	await timeline.evaluate((element) => { element.scrollTop = element.scrollHeight; });
	await expect(slots.last()).toHaveAttribute('data-track-mounted', 'true');
	await expect(resizeSource).toHaveAttribute('data-track-mounted', 'true');
	await page.mouse.move(resizeX, resizeY + 32);
	await expect.poll(() => resizeSource.evaluate((element) => element.getBoundingClientRect().height))
		.toBeGreaterThan(sourceHeight + 20);
	await page.mouse.up();
	await expect(resizeSource).toHaveAttribute('data-track-mounted', 'false');
	await expect.poll(() => resizeSource.evaluate((element) => element.getBoundingClientRect().height))
		.toBeGreaterThan(sourceHeight + 20);

	// A pointer-owned row survives scrolling even after focus leaves it. Native
	// drag startup cancels its pointer, so dragend owns that final release.
	await editor.getByRole('button', { name: 'Add track', exact: true }).focus();
	await timeline.evaluate((element) => { element.scrollTop = 0; });
	await expect(slots.first()).toHaveAttribute('data-track-mounted', 'true');
	await slots.first().dispatchEvent('pointerdown', { pointerId: 21, button: 0 });
	await slots.first().dispatchEvent('dragstart');
	await page.evaluate(() => { document.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 21 })); });
	await timeline.evaluate((element) => { element.scrollTop = element.scrollHeight; });
	await expect(slots.last()).toHaveAttribute('data-track-mounted', 'true');
	await expect(slots.first()).toHaveAttribute('data-track-mounted', 'true');
	await page.evaluate(() => { document.dispatchEvent(new Event('dragend')); });
	await expect(slots.first()).toHaveAttribute('data-track-mounted', 'false');
	expect(errors).toEqual([]);
});

test('Speed retains visited track canvases until Memory is selected', async ({ page }) => {
	await page.setViewportSize({ width: 1_200, height: 800 });
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles({
		name: 'track-viewport.scape',
		mimeType: SCAPE_MIME_TYPE,
		buffer: await createTrackViewportArchive(30),
	});
	await expect(editor).toHaveAttribute('data-project-id', PROJECT_ID);
	await waitForProjectActivation(editor);
	await setOptimization('Speed');

	const timeline = editor.locator('[data-timeline]');
	const slots = timeline.locator('[data-track-viewport-row]');
	const canvas = timeline.locator('canvas[data-waveform-renderer="audacity"]');
	await expect(canvas).toHaveCount(1);
	await expect(slots.last()).toHaveAttribute('data-track-mounted', 'false');
	const original = await canvas.elementHandle();
	await timeline.evaluate(element => { element.scrollTop = element.scrollHeight; });
	await expect(slots.last()).toHaveAttribute('data-track-mounted', 'true');
	await expect(slots.nth(1)).toHaveAttribute('data-track-mounted', 'true');
	expect(await original.evaluate(element => element.isConnected)).toBe(true);

	await timeline.evaluate(element => { element.scrollTop = 0; });
	await expect(canvas).toBeInViewport();
	expect(await canvas.evaluate((current, previous) => current === previous, original)).toBe(true);
	await timeline.evaluate(element => { element.scrollTop = element.scrollHeight; });
	await setOptimization('Memory');
	await expect(slots.nth(1)).toHaveAttribute('data-track-mounted', 'false');
	expect(await original.evaluate(element => element.isConnected)).toBe(false);
	await expect(slots.last()).toHaveAttribute('data-track-mounted', 'true');
	await setOptimization('Speed');
	await expect(slots.nth(1)).toHaveAttribute('data-track-mounted', 'false');

	async function setOptimization(mode) {
		await chooseCommandAction(page, editor, 'Edit', 'Preferences');
		const preferences = page.getByRole('dialog', { name: 'Editor preferences', exact: true });
		await preferences.getByRole('tab', { name: /Advanced$/u }).click();
		const optimization = preferences.getByRole('group', { name: 'Optimize for', exact: true });
		await chooseDropdown(page, optimization, mode);
		await preferences.getByRole('button', { name: 'Close', exact: true }).last().click();
		await expect(preferences).toBeHidden();
	}
});

async function createTrackViewportArchive(trackCount = TRACK_COUNT) {
	const sampleRate = toneA.buffer.readUInt32LE(24);
	const channelCount = toneA.buffer.readUInt16LE(22);
	const frameCount = toneA.buffer.readUInt32LE(40) / (channelCount * 2);
	const source = createAudioSource({
		id: 'viewport-source', storageKey: 'viewport-source', name: toneA.name,
		sampleRate, channelCount, frameCount,
	});
	const clip = createAudioClip({
		id: 'viewport-clip', sourceId: source.id, title: toneA.name,
		timelineStartFrame: 0, sourceStartFrame: 0,
		sourceDurationFrames: frameCount, durationFrames: frameCount,
	});
	const tracks = Array.from({ length: trackCount }, (_, index) => createAudioTrack({
		id: `viewport-track-${index + 1}`,
		name: index === 1 ? 'browser-tone-a' : `Track ${index + 1}`,
		clipIds: index === 1 ? [clip.id] : [],
		height: 300,
	}, sampleRate));
	const project = createSoundscaperProject({
		id: PROJECT_ID, title: 'Track viewport project', now: '2026-10-01T12:00:00.000Z',
		sampleRate, tracks, sources: [source], clips: [clip],
	});
	const store = createProjectStore({
		indexedDB: null, databaseName: `browser-track-viewport-fixture-${crypto.randomUUID()}`, preferOpfs: false,
	});
	try {
		const writer = await store.beginSourceWrite(source.storageKey, {
			name: source.name, mimeType: source.mimeType, sampleRate, channelCount,
			chunkFrames: source.chunkFrames,
		});
		const channels = Array.from({ length: channelCount }, (_, channel) => Float32Array.from(
			{ length: frameCount }, (_, frame) => toneA.buffer.readInt16LE(44 + (frame * channelCount + channel) * 2) / 32768,
		));
		await writer.write(channels);
		await writer.commit();
		const exported = await exportScapeProject(project, store);
		if (!(exported.blob instanceof Blob)) throw new Error('Track viewport fixture export did not return a Blob.');
		return Buffer.from(await exported.blob.arrayBuffer());
	} finally {
		await store.close();
	}
}

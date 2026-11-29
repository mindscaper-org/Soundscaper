/* SPDX-License-Identifier: AGPL-3.0-only */

import { envelopeValueAtFrame } from '../../src/common/editor/automation.js';
import { createWavFixture, expect, test } from './audio-editor-test-fixtures.js';
import { setClipTimeFrames } from './audio-editor-clip-timing-test-helpers.js';
import { bootEditor, clipByName, closeClipProperties, disableNativeSavePicker, importFiles, openClipProperties,
	showClipTimingFields } from './audio-editor-test-helpers.js';
import { addClipGainPoint, persistedProject } from './helpers/complex-editing-workflows.js';
import { exportSamples } from './helpers/round2-audio-export.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';

test.use({ browserCoverage: false, bypassCSP: true });

test('the clip gain tool feeds Tracktion playback and export after trimming and at double speed', async ({ page }) => {
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	const fixture = createWavFixture({ name: 'Envelope source.wav', frequency: 440, duration: 1, channelCount: 2 });
	for (let offset = 44; offset < fixture.buffer.length; offset += 4) {
		fixture.buffer.writeInt16LE(8192, offset);
		fixture.buffer.writeInt16LE(-4096, offset + 2);
	}
	await importFiles(editor, [fixture]);
	const target = clipByName(editor, fixture.name);
	const points = await addClipGainPoint(page, editor, target, .42);
	const handle = await points.first().boundingBox();
	expect(handle).not.toBeNull();
	const x = handle.x + handle.width / 2;
	const y = handle.y + handle.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x, y + 20, { steps: 4 });
	await page.mouse.up();
	await editor.getByRole('button', { name: 'Clip gain', exact: true }).click();
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	const projectId = await editor.getAttribute('data-project-id');
	const original = (await persistedProject(page, projectId)).clips[0];
	expect(original.envelope).toHaveLength(1);
	expect(original.envelope[0].value).toBeLessThan(.85);
	const panel = await openClipProperties(page, editor, target);
	await showClipTimingFields(panel);
	await setClipTimeFrames(panel, 'durationFrame', 40_000);
	await setClipTimeFrames(panel, 'sourceInFrame', 2_400);
	await closeClipProperties(panel);
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	const clip = (await persistedProject(page, projectId)).clips[0];
	expect(clip.envelope.length).toBeGreaterThan(0);
	const { durationFrames, envelope } = clip;
	const frames = [2400, 8174, 16_000, 26_550, durationFrames - 896];
	const expected = frame => .25 * envelopeValueAtFrame(envelope, frame, durationFrames);
	const exported = await exportSamples(page, editor);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: durationFrames }]);
	for (const frame of frames) expect(exported[frame]).toBeCloseTo(expected(frame), 4);

	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expectPlayback(page, frames, 0, 1, expected);
	await editor.getByRole('button', { name: 'Play', exact: true }).waitFor();
	await editor.getByRole('button', { name: 'Play options', exact: true }).click();
	const preservePitch = editor.getByRole('menuitem', { name: 'Preserve pitch', exact: true });
	if (await preservePitch.getAttribute('aria-checked') === 'true') await preservePitch.click();
	await editor.getByRole('slider', { name: 'Playback speed', exact: true }).fill('2');
	await page.keyboard.press('Escape');
	await editor.getByRole('button', { name: 'Play at speed', exact: true }).click();
	await expectPlayback(page, frames, 1, 2, expected);
});

async function expectPlayback(page, frames, stream, rate, expected) {
	const nativeFrames = frames.map(frame => Math.floor(frame / rate));
	await expect.poll(() => page.evaluate(index => globalThis.__tracktionListening.streams[index]?.length ?? 0, stream), { timeout: 12_000 })
		.toBeGreaterThan(nativeFrames.at(-1));
	const pcm = await page.evaluate(({ nativeFrames, stream }) =>
		nativeFrames.map(frame => globalThis.__tracktionListening.streams[stream][frame]), { nativeFrames, stream });
	for (const [index, frame] of nativeFrames.entries()) expect(pcm[index]).toBeCloseTo(expected(frame * rate), 4);
}

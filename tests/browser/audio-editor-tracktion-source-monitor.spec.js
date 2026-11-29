/* SPDX-License-Identifier: AGPL-3.0-only */

import { createWavFixture, expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, clipByName, clipField, commitInput, importFiles, openClipProperties, openSourceMonitor } from './audio-editor-test-helpers.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';

test.use({ bypassCSP: true });

test('the timeline and Source Monitor take turns playing through Tracktion', async ({ page }) => {
	await installTracktionListeningCapture(page);
	await page.addInitScript(() => {
		globalThis.__sourceMonitorTransport = [];
		globalThis.__sourceMonitorLegacyRenders = 0;
		const post = Worker.prototype.postMessage;
		Worker.prototype.postMessage = function (message, ...ports) {
			const request = message?.request;
			if (message?.type === 'render' && typeof message.wasmUrl === 'string') globalThis.__sourceMonitorLegacyRenders += 1;
			if (['playSelection', 'setLoop'].includes(request?.kind)) globalThis.__sourceMonitorTransport.push(request);
			return Reflect.apply(post, this, [message, ...ports]);
		};
	});

	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	const input = createWavFixture({ name: 'monitor.wav', duration: 2, frequency: 220 });
	await importFiles(editor, [input]);
	const clip = clipByName(editor, input.name);
	const properties = await openClipProperties(page, editor, clip);
	await commitInput(clipField(properties, 'pitchCents'), '12');
	const source = await openSourceMonitor(page, editor, clip);
	const timeline = name => editor.locator('.kw-audio-editor__transport').getByRole('button', { name, exact: true });
	const monitor = name => source.getByRole('button', { name, exact: true });
	const receivedFrames = stream => page.evaluate(index => globalThis.__tracktionListening.streams[index]?.length ?? 0, stream);
	await timeline('Play').click();
	await expect.poll(() => receivedFrames(0)).toBeGreaterThan(4_096);
	await timeline('Stop').click();

	const waveform = source.getByRole('region', { name: 'Source waveform', exact: true });
	const bounds = await waveform.boundingBox();
	expect(bounds).not.toBeNull();
	const y = bounds.y + bounds.height / 2;
	await page.mouse.move(bounds.x + bounds.width / 4, y);
	await page.mouse.down();
	await page.mouse.move(bounds.x + bounds.width / 2, y, { steps: 4 });
	await page.mouse.up();

	const legacyRendersBefore = await page.evaluate(() => globalThis.__sourceMonitorLegacyRenders);
	await monitor('Play').click();
	await expect.poll(() => receivedFrames(1)).toBeGreaterThan(4_096);
	await expect(monitor('Play')).toBeVisible();
	const selection = await page.evaluate(() => globalThis.__sourceMonitorTransport.findLast(request => request.kind === 'playSelection'));
	expect(selection.start).toBeGreaterThan(0);
	expect(selection.end).toBeLessThan(96_000);
	expect(await receivedFrames(1)).toBe(selection.end - selection.start);
	expect(await page.evaluate(() => globalThis.__sourceMonitorLegacyRenders)).toBe(legacyRendersBefore);
	const pcm = await page.evaluate(() => globalThis.__tracktionListening.streams[1].slice(2_048, 8_192));
	const peak = Math.max(...pcm.map(Math.abs));
	const cycles = pcm.reduce((count, sample, index) => count + (pcm[index - 1] <= 0 && sample > 0 ? 1 : 0), 0);
	expect(peak).toBeGreaterThan(.05);
	expect(Math.abs(cycles * 48_000 / pcm.length - 440)).toBeLessThan(12);

	await monitor('Loop selection').click();
	await monitor('Play').click();
	await expect.poll(() => receivedFrames(2)).toBeGreaterThan(selection.end - selection.start);
	const loop = await page.evaluate(() => globalThis.__sourceMonitorTransport.findLast(request => request.kind === 'setLoop' && request.enabled));
	expect(loop).toMatchObject({ start: selection.start, end: selection.end });
	await expect(monitor('Pause')).toBeVisible();
	await timeline('Play').click();
	await expect.poll(() => receivedFrames(3)).toBeGreaterThan(4_096);
	await expect(monitor('Play')).toBeVisible();
	await timeline('Stop').click();
});

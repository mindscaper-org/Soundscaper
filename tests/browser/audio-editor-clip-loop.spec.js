import { capturePassingScreenshot } from './helpers/passing-screenshots.js';
import { exportSamples } from './helpers/round2-audio-export.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';
import { expect, test, monoTone, createWavFixture } from './audio-editor-test-fixtures.js';
import { bootEditor, clipByName, clipField, closeClipProperties, collectClientErrors, commitInput, disableNativeSavePicker, importFiles, openClipProperties, registerAudioEditorHooks } from './audio-editor-test-helpers.js';

async function selectClip(clip) {
	await clip.locator('.clip-header').click();
}

async function beginDrag(page, handle, delta) {
	await handle.locator('xpath=ancestor::*[@data-clip-id][1]').hover();
	const bounds = await handle.boundingBox();
	expect(bounds).not.toBeNull();
	const x = bounds.x + bounds.width / 2;
	const y = bounds.y + bounds.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x + delta, y, { steps: 5 });
}

async function drag(page, handle, delta) {
	await beginDrag(page, handle, delta);
	await page.mouse.up();
}

async function expectNativeTrimPosition(clip) {
	const trim = await clip.getByRole('button', { name: 'Trim right edge', exact: true }).boundingBox();
	const clock = await clip.getByRole('button', { name: 'Stretch right edge', exact: true }).boundingBox();
	expect(trim).not.toBeNull();
	expect(clock).not.toBeNull();
	expect(trim.x + trim.width / 2).toBeCloseTo(clock.x + clock.width / 2, 1);
}

function patternedTone() {
	const fixture = createWavFixture({ name: 'loop-pattern.wav', frequency: 440, channelCount: 1 });
	const frames = (fixture.buffer.length - 44) / 2;
	for (let frame = 0; frame < frames; frame++) {
		const offset = 44 + frame * 2;
		const gain = frame < frames * 0.6 ? 0.35 : 1;
		fixture.buffer.writeInt16LE(Math.round(fixture.buffer.readInt16LE(offset) * gain), offset);
	}
	return fixture;
}

async function waveformRepeatProfile(waveform) {
	return waveform.evaluate(canvas => {
		const maximum = canvas.__kwWaveformPlan?.channels[0]?.maximum;
		if (!maximum?.length) return null;
		return Array.from({ length: 4 }, (_, repeat) => [0.25, 0.8].map(position => {
			const column = Math.min(maximum.length - 1, Math.floor((repeat + position) * maximum.length / 4));
			return maximum[column];
		}));
	});
}

test.describe('clip looping', () => {
	registerAudioEditorHooks();
	test('shows the loop icon beneath the clock whenever the clip is selected, without a menu toggle', async ({ page }) => {
		const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
		await importFiles(editor, [monoTone]);
		const clip = clipByName(editor, monoTone.name);
		await selectClip(clip);
		const loop = clip.getByRole('slider', { name: 'Looped clip length', exact: true });
		await expect(loop).toBeVisible();
		await expect(loop).toHaveCSS('opacity', '1');
		await expect(loop).toHaveCSS('pointer-events', 'auto');
		await expect(loop).toContainText('\uEF1F');
		const clock = await clip.getByRole('button', { name: 'Stretch right edge', exact: true }).boundingBox();
		expect((await loop.boundingBox()).y).toBeGreaterThan(clock.y + clock.height);
		await expectNativeTrimPosition(clip);
		await clip.locator('.clip-header').click({ button: 'right' });
		await expect(page.getByRole('menuitem', { name: 'Loop clip', exact: true })).toHaveCount(0);
		await page.keyboard.press('Escape');
		await clip.click({ position: { x: 30, y: 50 } });
		await expect(loop).toHaveCount(0);
		await selectClip(clip);
		await expect(loop).toBeVisible();
	});

	test('keeps ordinary trim behavior and placement until the loop handle extends past one repetition', async ({ page }) => {
		const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
		await importFiles(editor, [monoTone]);
		const clip = clipByName(editor, monoTone.name);
		await selectClip(clip);
		const loop = clip.getByRole('slider', { name: 'Looped clip length', exact: true });
		const initial = Number(await loop.getAttribute('aria-valuenow'));
		const width = (await clip.locator('.clip-display').boundingBox()).width;
		await expectNativeTrimPosition(clip);
		await drag(page, clip.getByRole('button', { name: 'Trim right edge', exact: true }), -width / 2);
		await expect.poll(async () => Number(await loop.getAttribute('aria-valuenow'))).toBeCloseTo(initial / 2, 3);
		await expect(clip.locator('[data-loop-boundary-frame]')).toHaveCount(0);
		await expectNativeTrimPosition(clip);
		await loop.press('ArrowRight');
		await expect.poll(async () => Number(await loop.getAttribute('aria-valuenow'))).toBeCloseTo(initial, 3);
		await expect(clip.locator('[data-loop-boundary-frame]')).toHaveCount(1);
	});

	test('snaps repetitions, trims the loop period while preserving total length, and undoes each drag', async ({ page }, testInfo) => {
		const errors = collectClientErrors(page);
		const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
		await importFiles(editor, [monoTone]);
		const clip = clipByName(editor, monoTone.name);
		await selectClip(clip);
		const loop = clip.getByRole('slider', { name: 'Looped clip length', exact: true });
		await expect(loop).toBeVisible();
		const initialLength = Number(await loop.getAttribute('aria-valuenow'));
		const width = (await clip.locator('.clip-display').boundingBox()).width;
		await drag(page, loop, width + 1);
		await expect(loop).toHaveAttribute('aria-valuenow', String(initialLength * 2));
		await expect(clip.locator('[data-loop-boundary-frame]')).toHaveCount(1);
		const overallLength = await clip.getAttribute('aria-label');
		await drag(page, clip.getByRole('button', { name: 'Trim right edge', exact: true }), -width / 2);
		await expect(clip).toHaveAttribute('aria-label', overallLength);
		await expect(clip.locator('[data-loop-boundary-frame]')).toHaveCount(3);
		await capturePassingScreenshot(clip, { path: testInfo.outputPath('clip-loop.png') });
		await editor.getByRole('button', { name: 'Undo', exact: true }).click();
		await expect(clip.locator('[data-loop-boundary-frame]')).toHaveCount(1);
		await editor.getByRole('button', { name: 'Undo', exact: true }).click();
		await expect(loop).toHaveAttribute('aria-valuenow', String(initialLength));
		await editor.getByRole('button', { name: 'Redo', exact: true }).click();
		await expect(loop).toHaveAttribute('aria-valuenow', String(initialLength * 2));
		expect(errors).toEqual([]);
	});

	test('returns to native trim placement and length changes after dragging four repetitions back to one', async ({ page }) => {
		await page.setViewportSize({ width: 1920, height: 900 });
		const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
		await importFiles(editor, [monoTone]);
		const clip = clipByName(editor, monoTone.name);
		await selectClip(clip);
		const loop = clip.getByRole('slider', { name: 'Looped clip length', exact: true });
		const initial = Number(await loop.getAttribute('aria-valuenow'));
		const width = (await clip.locator('.clip-display').boundingBox()).width;
		// Give the native left handle room inside the timeline instead of the track controls.
		const initialX = (await clip.boundingBox()).x;
		await drag(page, clip.locator('.clip-header'), width);
		await expect.poll(async () => (await clip.boundingBox()).x).toBeGreaterThan(initialX + width / 2);
		await selectClip(clip);
		await drag(page, loop, width * 3 + 1);
		await expect(loop).toHaveAttribute('aria-valuenow', String(initial * 4));
		await expect(clip.locator('[data-loop-boundary-frame]')).toHaveCount(3);
		await drag(page, loop, -width * 3);
		await expect(loop).toHaveAttribute('aria-valuenow', String(initial));
		await expect(clip.locator('[data-loop-boundary-frame]')).toHaveCount(0);
		await expectNativeTrimPosition(clip);
		await drag(page, clip.getByRole('button', { name: 'Trim right edge', exact: true }), -width / 2);
		await expect.poll(async () => Number(await loop.getAttribute('aria-valuenow'))).toBeCloseTo(initial / 2, 3);
		await editor.getByRole('button', { name: 'Undo', exact: true }).click();
		await expect(loop).toHaveAttribute('aria-valuenow', String(initial));
		await drag(page, clip.getByRole('button', { name: 'Trim left edge', exact: true }), width / 4);
		await expect.poll(async () => Number(await loop.getAttribute('aria-valuenow'))).toBeCloseTo(initial * 0.75, 3);
		await expect(clip.locator('[data-loop-boundary-frame]')).toHaveCount(0);
		await expectNativeTrimPosition(clip);
	});

	test('supports keyboard resizing, cancellation, partial repeats and returning to one repetition', async ({ page }) => {
		const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
		await importFiles(editor, [monoTone]);
		const clip = clipByName(editor, monoTone.name);
		await selectClip(clip);
		const loop = clip.getByRole('slider', { name: 'Looped clip length', exact: true });
		const initial = Number(await loop.getAttribute('aria-valuenow'));
		await loop.focus();
		await loop.press('ArrowRight');
		await expect(loop).toHaveAttribute('aria-valuenow', String(initial * 2));
		await loop.press('Shift+ArrowRight');
		await expect(loop).toHaveAttribute('aria-valuenow', String(initial * 2 + 0.01));
		const length = await loop.getAttribute('aria-valuenow');
		const bounds = await loop.boundingBox();
		await page.mouse.move(bounds.x + 5, bounds.y + 5);
		await page.mouse.down();
		await page.mouse.move(bounds.x + 35, bounds.y + 5);
		await page.keyboard.press('Escape');
		await page.mouse.up();
		await expect(loop).toHaveAttribute('aria-valuenow', length);
		await loop.press('Shift+ArrowLeft');
		await loop.press('ArrowLeft');
		await expect(loop).toHaveAttribute('aria-valuenow', String(initial));
		await expect(clip.locator('[data-loop-boundary-frame]')).toHaveCount(0);
		await expectNativeTrimPosition(clip);
	});

	test('preserves repeated waveform content and repeat count throughout a stretch preview', async ({ page }, testInfo) => {
		const errors = collectClientErrors(page);
		await page.setViewportSize({ width: 1920, height: 900 });
		const fixture = patternedTone();
		const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
		await importFiles(editor, [fixture]);
		const clip = clipByName(editor, fixture.name);
		await selectClip(clip);
		const loop = clip.getByRole('slider', { name: 'Looped clip length', exact: true });
		for (let repeat = 1; repeat < 4; repeat++) await loop.press('ArrowRight');
		await expect(clip.locator('[data-loop-boundary-frame]')).toHaveCount(3);
		const waveform = clip.locator('canvas.clip-body__waveform');
		await expect.poll(() => waveformRepeatProfile(waveform)).not.toBeNull();
		const initialLength = Number(await loop.getAttribute('aria-valuenow'));
		const width = (await clip.locator('.clip-display').boundingBox()).width;
		await beginDrag(page, clip.getByRole('button', { name: 'Stretch right edge', exact: true }), width);
		await expect.poll(async () => Number(await loop.getAttribute('aria-valuenow'))).toBeCloseTo(initialLength * 2, 3);
		await expect(clip.locator('[data-loop-boundary-frame]')).toHaveCount(3);
		const boundaryRatios = await clip.evaluate(element => {
			const display = element.querySelector('.clip-display').getBoundingClientRect();
			return [...element.querySelectorAll('[data-loop-boundary-frame]')].map(marker => (marker.getBoundingClientRect().x - display.x) / display.width);
		});
		for (let boundary = 0; boundary < boundaryRatios.length; boundary++) expect(boundaryRatios[boundary]).toBeCloseTo((boundary + 1) / 4, 2);
		const during = await waveformRepeatProfile(waveform);
		for (const [low, high] of during) {
			expect(low).toBeGreaterThan(0.08);
			expect(high).toBeGreaterThan(low * 2);
			expect(low).toBeCloseTo(during[0][0], 2);
			expect(high).toBeCloseTo(during[0][1], 2);
		}
		await capturePassingScreenshot(clip, { path: testInfo.outputPath('loop-stretch-preview.png') });
		await page.mouse.up();
		await expect(clip.locator('[data-loop-boundary-frame]')).toHaveCount(3);
		await expect.poll(async () => {
			const committed = await waveformRepeatProfile(waveform);
			return committed && committed.every((pair, repeat) => pair.every((value, phase) => Math.abs(value - during[repeat][phase]) < 0.01));
		}).toBe(true);
		expect(errors).toEqual([]);
	});

	test('preserves loop length and repeat count when rendering pitch and speed from the clip menu', async ({ page }) => {
		test.setTimeout(90_000);
		const errors = collectClientErrors(page);
		const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
		await importFiles(editor, [monoTone]);
		const clip = clipByName(editor, monoTone.name);
		await selectClip(clip);
		const loop = clip.getByRole('slider', { name: 'Looped clip length', exact: true });
		for (let repeat = 1; repeat < 4; repeat++) await loop.press('ArrowRight');
		const initialLength = Number(await loop.getAttribute('aria-valuenow'));
		const properties = await openClipProperties(page, editor, clip);

		await commitInput(clipField(properties, 'pitchCents'), '2');
		await commitInput(clipField(properties, 'speedRatio'), '200');
		await closeClipProperties(properties);
		await expect(loop).toHaveAttribute('aria-valuenow', String(initialLength / 2));
		await expect(clip.locator('[data-loop-boundary-frame]')).toHaveCount(3);
		await clip.getByRole('button', { name: 'Clip menu', exact: true }).click();
		await page.locator('.audio-editor-clip-context-menu')
			.getByRole('menuitem', { name: 'Render pitch and speed', exact: true }).click();
		const rendered = clipByName(editor, `${monoTone.name} — Render pitch and speed`);
		await expect(rendered).toBeVisible({ timeout: 60_000 });
		await expect(rendered.getByRole('button', { name: 'Clip pitch', exact: true })).toHaveCount(0);
		await expect(rendered.getByRole('button', { name: 'Clip speed', exact: true })).toHaveCount(0);
		await expect(rendered.getByRole('slider', { name: 'Looped clip length', exact: true })).toHaveAttribute('aria-valuenow', String(initialLength / 2));
		await expect(rendered.locator('[data-loop-boundary-frame]')).toHaveCount(3);
		expect(errors).toEqual([]);
	});

	test.describe('Tracktion clip loop playback', () => {
		test.use({ bypassCSP: true });
		test('exports and plays repeated audio at its original speed through Tracktion', async ({ page }) => {
			await disableNativeSavePicker(page);
			await observeTracktionRenders(page);
			await installTracktionListeningCapture(page);
			const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
			const fixture = patternedTone();
			await importFiles(editor, [fixture]);
			const clip = clipByName(editor, fixture.name);
			await selectClip(clip);
			await clip.getByRole('slider', { name: 'Looped clip length', exact: true }).press('ArrowRight');
			const period = 38_400;
			const exported = await exportSamples(page, editor);
			expect(exported).toHaveLength(period * 2);
			expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: period * 2 }]);
			await editor.getByRole('slider', { name: 'Playhead', exact: true }).press('Home');
			await editor.getByRole('button', { name: 'Play', exact: true }).click();
			const capturedLength = () => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0);
			await expect.poll(capturedLength, { timeout: 15_000 }).toBeGreaterThan(67_200);
			const played = await page.evaluate(() => globalThis.__tracktionListening.streams[0]);
			for (const samples of [exported, played]) {
				const firstCycle = samples.slice(4_800, 28_800);
				const differences = firstCycle.map((value, index) => Math.abs(value - samples[4_800 + period + index]));
				expect(Math.max(...differences)).toBeLessThan(.001);
				for (const frame of [4_802, 11_100, 19_210, 23_770, 28_732]) {
					const original = fixture.buffer.readInt16LE(44 + frame * 2) / 32_768;
					expect(samples[frame]).toBeCloseTo(original * Math.SQRT1_2, 3);
				}
			}
		});

		test('keeps the phase of a reversed repeat during Play at speed', async ({ page }) => {
			await installTracktionListeningCapture(page);
			const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
			const fixture = patternedTone();
			await importFiles(editor, [fixture]);
			const clip = clipByName(editor, fixture.name);
			await selectClip(clip);
			await clip.getByRole('slider', { name: 'Looped clip length', exact: true }).press('ArrowRight');
			const properties = await openClipProperties(page, editor, clip);
			const reverse = properties.getByRole('switch', { name: 'Reverse', exact: true });
			await reverse.click();
			await expect(reverse).toBeChecked();
			await closeClipProperties(properties);
			await editor.getByRole('slider', { name: 'Playhead', exact: true }).press('Home');
			await editor.getByRole('button', { name: 'Play options', exact: true }).click();
			const preserve = editor.getByRole('menuitem', { name: 'Preserve pitch', exact: true });
			if (await preserve.getAttribute('aria-checked') === 'true') await preserve.click();
			await editor.getByRole('slider', { name: 'Playback speed', exact: true }).fill('2');
			await page.keyboard.press('Escape');
			await editor.getByRole('button', { name: 'Play at speed', exact: true }).click();
			const capturedLength = () => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0);
			await expect.poll(capturedLength, { timeout: 15_000 }).toBeGreaterThan(25_000);
			const { streams: [played], settings } = await page.evaluate(() => globalThis.__tracktionListening);
			expect(settings[0]?.rate).toBe(2);
			for (const frame of [4_802, 12_002, 19_199, 19_200, 19_201, 24_002]) {
				const sourceFrame = 38_399 - (frame * 2 % 38_400);
				const original = fixture.buffer.readInt16LE(44 + sourceFrame * 2) / 32_768;
				expect(played[frame]).toBeCloseTo(original * Math.SQRT1_2, 3);
			}
		});

		test('plays independently pitched and stretched repeats through Tracktion', async ({ page }) => {
			await disableNativeSavePicker(page);
			await observeTracktionRenders(page);
			await installTracktionListeningCapture(page);
			const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
			await importFiles(editor, [monoTone]);
			const clip = clipByName(editor, monoTone.name);
			await selectClip(clip);
			await clip.getByRole('slider', { name: 'Looped clip length', exact: true }).press('ArrowRight');
			const properties = await openClipProperties(page, editor, clip);
			await commitInput(clipField(properties, 'pitchCents'), '7');
			await commitInput(clipField(properties, 'speedRatio'), '200');
			await closeClipProperties(properties);
			const period = 19_200;
			const wav = await exportSamples(page, editor);
			expect(wav).toHaveLength(period * 2);
			expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: period * 2 }]);
			await editor.getByRole('slider', { name: 'Playhead', exact: true }).press('Home');
			await editor.getByRole('button', { name: 'Play options', exact: true }).click();
			const preserve = editor.getByRole('menuitem', { name: 'Preserve pitch', exact: true });
			if (await preserve.getAttribute('aria-checked') === 'true') await preserve.click();
			await editor.getByRole('slider', { name: 'Playback speed', exact: true }).fill('2');
			await page.keyboard.press('Escape');
			await editor.getByRole('button', { name: 'Play at speed', exact: true }).click();
			await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0), { timeout: 15_000 }).toBeGreaterThan(16_800);
			const played = await page.evaluate(() => globalThis.__tracktionListening.streams[0]);
			for (const [samples, cycle, frequency] of [[wav, period, 659.26], [played, period / 2, 1318.51]]) {
				const first = samples.slice(2_000, 6_800);
				const matches = first.map((value, index) => Math.abs(value - samples[2_000 + cycle + index]));
				expect(Math.max(...matches)).toBeLessThan(.001);
				expect(Math.max(...first.map(Math.abs))).toBeGreaterThan(.05);
				const crossings = first.filter((value, index) => index > 0 && first[index - 1] <= 0 && value > 0).length;
				expect(Math.abs(crossings * 10 - frequency)).toBeLessThan(16);
			}
		});
	});
});

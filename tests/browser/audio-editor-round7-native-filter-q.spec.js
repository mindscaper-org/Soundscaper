/* SPDX-License-Identifier: AGPL-3.0-only */

import { createAudioClip, createAudioSource, createAudioTrack } from '../../src/common/editor/project-media-factory.ts';
import { exportScapeProject } from '../../src/common/editor/scape-project.js';
import { createProjectStore } from '../../src/common/editor/storage.js';
import { createSoundscaperProject } from '../../src/soundscaper/editor-project.ts';
import { createWavFixture, expect, test } from './audio-editor-test-fixtures.js';
import { addRackEffect, bootEditor, closeDialog, commitInput, disableNativeSavePicker,
	importFiles, openEffectsForTrack, waitForProjectActivation } from './audio-editor-test-helpers.js';
import { exportSamples } from './helpers/round2-audio-export.js';
import { persistedProject } from './helpers/complex-editing-workflows.js';
import { chooseTrackMenuAction } from './helpers/track-menu.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';

test.use({ browserCoverage: false, bypassCSP: true });

for (const name of ['Resonant low-pass filter', 'Resonant high-pass filter']) {
	test(`${name} renders the authored default Q at its cutoff`, async ({ page }) => {
		await disableNativeSavePicker(page);
		await observeTracktionRenders(page);
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [createWavFixture({ name: 'resonant cutoff recording.wav', sampleRate: 48_000,
			frequency: 1000, duration: 3, channelCount: 2, channelAmplitudes: [.5, .5] })]);
		const panel = await openEffectsForTrack(editor, 1);
		await addRackEffect(page, panel, 'track', name);
		const dialog = page.getByRole('dialog', { name, exact: true });
		await commitInput(dialog.locator('[data-effect-param="frequency"] input'), '1000');
		await expect(dialog.locator('[data-effect-param="q"] input')).toHaveValue('0.707');
		await closeDialog(dialog);
		const samples = (await exportSamples(page, editor)).slice(48_000, 96_000);
		expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: 144_000 }]);
		expect(rms(samples)).toBeCloseTo(.5 * .707 / Math.SQRT2, 4);
	});
}

test('Tracktion plays and exports authored resonant filter frequency and Q automation', async ({ page }) => {
	const { project, file } = await resonantAutomationArchive();
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/embed/en/');
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	const track = editor.locator('[data-track-row][data-track-id="voice"]');
	await chooseTrackMenuAction(page, editor, track, 'Add automation');
	const parameter = track.getByRole('combobox', { name: 'Automation parameter', exact: true });
	for (const label of ['Frequency', 'Q']) {
		await parameter.selectOption({ label });
		await expect(track.locator('[data-automation-point-id]')).toHaveCount(2);
	}
	const frames = [[12_000, 16_800], [36_000, 40_800], [72_000, 76_800]];
	const exported = await exportSamples(page, editor);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: 96_000 }]);
	const amplitudes = frames.map(([start, end]) => rms(exported.slice(start, end)));
	expect(amplitudes[0]).toBeLessThan(.02);
	expect(amplitudes[1]).toBeCloseTo(.5 * .707 / Math.SQRT2, 4);
	expect(amplitudes[2]).toBeCloseTo(.5 * 1.5 / Math.SQRT2, 4);
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0)).toBeGreaterThan(frames.at(-1)[1]);
	const played = await page.evaluate(ranges => ranges.map(([start, end]) => globalThis.__tracktionListening.streams[0].slice(start, end)), frames);
	for (const [index, samples] of played.entries()) expect(rms(samples)).toBeCloseTo(amplitudes[index], 5);
});

test('Tracktion auditions and cancels resonant filter Touch gestures from the effect dialog', async ({ page }) => {
	const { project, file } = await resonantAutomationArchive({ gesture: true });
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	const track = editor.locator('[data-track-row][data-track-id="voice"]');
	await chooseTrackMenuAction(page, editor, track, 'Add automation');
	const parameter = track.getByRole('combobox', { name: 'Automation parameter', exact: true });
	const mode = track.getByRole('combobox', { name: 'Automation mode', exact: true });
	const arm = async label => {
		await parameter.selectOption({ label });
		await mode.selectOption('touch');
		await expect(mode).toHaveValue('touch');
	};
	await arm('Frequency');
	const baseline = await persistedProject(page, project.id);
	const panel = await openEffectsForTrack(editor, 0);
	const name = 'Resonant low-pass filter';
	const openEffect = () => panel.getByRole('group', { name, exact: true }).getByRole('button', { name: 'Select effect', exact: true }).click();
	await openEffect();
	const dialog = page.getByRole('dialog', { name, exact: true });
	const cutoff = dialog.getByRole('slider', { name: /^Frequency:/u });
	const q = dialog.getByRole('slider', { name: /^Q:/u });
	const output = () => page.evaluate(() => globalThis.__tracktionListening.streams.at(-1)?.slice(-4800) ?? [])
		.then(samples => samples.length === 4800 ? rms(samples) : Infinity);
	const tone = resonance => .5 * resonance / Math.SQRT2;
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(output).toBeCloseTo(tone(.707), 4);
	await cutoff.focus();
	await page.keyboard.down('Home');
	await expect(cutoff).toHaveAttribute('aria-valuenow', '10');
	await expect.poll(output, { timeout: 2_000 }).toBeLessThan(.001);
	await page.keyboard.press('Escape');
	await page.keyboard.up('Home');
	await expect.poll(output).toBeCloseTo(tone(.707), 4);
	await closeDialog(dialog);
	await arm('Q');
	await openEffect();
	await q.focus();
	const previewQ = async () => {
		await page.keyboard.down('Shift');
		await page.keyboard.down('ArrowUp');
		await expect.poll(async () => Number(await q.getAttribute('aria-valuenow'))).toBeCloseTo(.807, 5);
		await expect.poll(output, { timeout: 2_000 }).toBeCloseTo(tone(.807), 4);
	};
	await previewQ();
	await page.keyboard.press('Escape');
	await page.keyboard.up('ArrowUp');
	await page.keyboard.up('Shift');
	await expect.poll(output).toBeCloseTo(tone(.707), 4);
	const canceled = await persistedProject(page, project.id);
	expect(canceled.revision).toBe(baseline.revision);
	expect(canceled.automationLanes).toEqual(baseline.automationLanes);
	expect(await page.evaluate(() => globalThis.__tracktionListening.streams.length)).toBe(1);
	await previewQ();
	await page.keyboard.up('ArrowUp');
	await page.keyboard.up('Shift');
	await expect.poll(async () => (await persistedProject(page, project.id)).automationLanes
		.find(({ id }) => id === 'q').points.some(({ id }) => id.startsWith('automation-capture-'))).toBe(true);
	await expect.poll(output).toBeCloseTo(tone(.707), 4);
	await expect.poll(output, { timeout: 16_000 }).toBeCloseTo(tone(1.5), 4);
	const saved = await persistedProject(page, project.id);
	expect(saved.tracks[0].effects[0].params).toEqual(baseline.tracks[0].effects[0].params);
});

async function resonantAutomationArchive({ gesture = false } = {}) {
	const source = createAudioSource({ id: 'tone', sampleRate: 48_000, frameCount: gesture ? 720_000 : 96_000, channelCount: 2 });
	const strip = { kind: 'track', id: 'voice' };
	const frequency = gesture ? 1000 : 200;
	const effect = { id: 'filter', type: 'lowpass', enabled: true, params: { frequency, q: .707 } };
	const lane = (id, position, start, end) => ({ id, address: { kind: 'effect', strip, effectId: effect.id, parameterId: id },
		timebase: 'absolute-samples', points: [{ id: 'start', position: 0, value: start }, { id: 'end', position, value: end }],
		segments: [{ kind: 'hold' }] });
	const project = createSoundscaperProject({ id: 'automated-resonance', sources: [source],
		tracks: [createAudioTrack({ id: strip.id, name: 'Voice', clipIds: ['clip'], effects: [effect] })],
		clips: [createAudioClip({ id: 'clip', sourceId: source.id, durationFrames: source.frameCount, sourceDurationFrames: source.frameCount })],
		automationLanes: [lane('frequency', 24_000, frequency, 1000), lane('q', gesture ? 480_000 : 54_000, .707, 1.5)] });
	const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: crypto.randomUUID() });
	try {
		const writer = await store.beginSourceWrite(source.storageKey, source);
		for (let frame = 0; frame < source.frameCount; frame += source.chunkFrames) {
			const length = Math.min(source.chunkFrames, source.frameCount - frame);
			const tone = Float32Array.from({ length }, (_, offset) => .5 * Math.sin(2 * Math.PI * ((frame + offset) % 48) / 48));
			await writer.write([tone, tone]);
		}
		await writer.commit();
		const { blob } = await exportScapeProject(project, store);
		expect(blob).toBeTruthy();
		return { project, file: { name: 'Resonant automation.sscape', mimeType: 'application/zip', buffer: Buffer.from(await blob.arrayBuffer()) } };
	} finally { await store.close(); }
}

function rms(samples) {
	return Math.sqrt(samples.reduce((power, sample) => power + sample ** 2, 0) / samples.length);
}

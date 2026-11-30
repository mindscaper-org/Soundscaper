/* SPDX-License-Identifier: AGPL-3.0-only */

import { envelopeValueAtFrame } from '../../src/common/editor/automation.js';
import { createWavFixture, expect, test } from './audio-editor-test-fixtures.js';
import { addMidiNote, pianoRoll } from './audio-editor-midi-controls.js';
import { setClipGain } from './audio-editor-clip-settings-test-helpers.js';
import { setClipTimeFrames } from './audio-editor-clip-timing-test-helpers.js';
import { bootEditor, chooseNestedCommandAction, clipByName, closeClipProperties, disableNativeSavePicker, importFiles, openClipProperties,
	showClipTimingFields } from './audio-editor-test-helpers.js';
import { addClipGainPoint, persistedProject } from './helpers/complex-editing-workflows.js';
import { exportSamples } from './helpers/round2-audio-export.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';

test.use({ browserCoverage: false, bypassCSP: true });

test('moving a stopped clip replays through the same Tracktion Edit and media', async ({ page }) => {
	await installTracktionListeningCapture(page);
	await page.addInitScript(() => {
		globalThis.tracktionPlacements = [];
		const post = Worker.prototype.postMessage;
		Worker.prototype.postMessage = function (message, ...ports) {
			const request = message?.request;
			if (request?.kind === 'openPlaybackArchive' || request?.kind === 'moveClip') {
				globalThis.tracktionPlacements.push({ kind: request.kind, start: request.start });
			}
			return Reflect.apply(post, this, [message, ...ports]);
		};
	});
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	const fixture = createWavFixture({ name: 'Reusable playback media.wav', frequency: 750, duration: 2, sampleRate: 48_000,
		channelCount: 2, channelAmplitudes: [.25, .25] });
	await importFiles(editor, [fixture]);
	const play = editor.getByRole('button', { name: 'Play', exact: true });
	const stop = editor.getByRole('button', { name: 'Stop', exact: true });
	const capturedFrames = () => page.evaluate(() => globalThis.__tracktionListening.streams.flat().length);
	await play.click();
	await expect.poll(capturedFrames).toBeGreaterThan(4096);
	await stop.click();
	const panel = await openClipProperties(page, editor, clipByName(editor, fixture.name));
	await showClipTimingFields(panel);
	await setClipTimeFrames(panel, 'startFrame', 24_000);
	await closeClipProperties(panel);
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	const previous = await capturedFrames();
	await play.click();
	await expect.poll(capturedFrames).toBeGreaterThan(previous + 30_000);
	const result = await page.evaluate(before => {
		const pcm = globalThis.__tracktionListening.streams.flat().slice(before);
		return { requests: globalThis.tracktionPlacements, early: Math.max(...pcm.slice(4800, 9600).map(Math.abs)),
			later: Math.max(...pcm.slice(26_000, 30_000).map(Math.abs)) };
	}, previous);
	expect(result.requests).toEqual([{ kind: 'openPlaybackArchive', start: undefined }, { kind: 'moveClip', start: 24_000 }]);
	expect(result.early).toBe(0);
	expect(result.later).toBeCloseTo(.25, 3);
	await stop.click();
});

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
	await attenuateClipEnvelope(page, editor, target, .42);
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

test('MIDI Clip Properties gain and an edited envelope reach Tracktion playback and WAV export', async ({ page }) => {
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await chooseNestedCommandAction(page, editor, 'Tracks', ['Add new track', 'MIDI track (beta)']);
	await chooseNestedCommandAction(page, editor, 'Window', ['Piano roll (beta)']);
	await addMidiNote(pianoRoll(editor));
	const target = clipByName(editor, 'MIDI track (beta)');
	await expect(target).toBeVisible();
	let properties = await openClipProperties(page, editor, target);
	await showClipTimingFields(properties);
	await setClipTimeFrames(properties, 'durationFrame', 6_000);
	await closeClipProperties(properties);
	const reference = await exportSamples(page, editor);
	properties = await openClipProperties(page, editor, target);
	await setClipGain(properties, -12);
	await closeClipProperties(properties);
	await attenuateClipEnvelope(page, editor, target, .5);
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	const projectId = await editor.getAttribute('data-project-id');
	const { durationFrames, envelope, gain } = (await persistedProject(page, projectId)).clips[0];
	expect(durationFrames).toBe(6_000);
	expect(envelope).toHaveLength(1);
	expect(envelope[0].frame).toBeGreaterThan(1_480);
	expect(envelope[0].frame).toBeLessThan(3_570);
	expect(envelope[0].value).toBeLessThan(.85);
	expect(gain).toBeCloseTo(10 ** (-12 / 20), 4);
	const exported = await exportSamples(page, editor);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual(
		Array(2).fill({ start: 0, end: durationFrames }));
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0), { timeout: 12_000 })
		.toBeGreaterThan(5_700);
	const playback = await page.evaluate(() => globalThis.__tracktionListening.streams[0].slice(0, 5_700));
	// The native oscillator starts at a random phase. Compare energy over many cycles.
	const expected = reference.map((sample, frame) => sample * gain * envelopeValueAtFrame(envelope, frame, durationFrames));
	for (const [start, end] of [[480, 2_440], [3_690, 5_700]]) {
		const volume = rms(expected.slice(start, end));
		expect(volume).toBeGreaterThan(.003);
		expect(Math.abs(rms(exported.slice(start, end)) / volume - 1)).toBeLessThan(.05);
		expect(Math.abs(rms(playback.slice(start, end)) / volume - 1)).toBeLessThan(.05);
	}
});

async function attenuateClipEnvelope(page, editor, clip, position) {
	const points = await addClipGainPoint(page, editor, clip, position);
	const handle = await points.first().boundingBox();
	expect(handle).not.toBeNull();
	const x = handle.x + handle.width / 2;
	const y = handle.y + handle.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x, y + 20, { steps: 4 });
	await page.mouse.up();
	await editor.getByRole('button', { name: 'Clip gain', exact: true }).click();
}

function rms(samples) {
	return Math.sqrt(samples.reduce((energy, sample) => energy + sample ** 2, 0) / samples.length);
}

async function expectPlayback(page, frames, stream, rate, expected) {
	const nativeFrames = frames.map(frame => Math.floor(frame / rate));
	await expect.poll(() => page.evaluate(index => globalThis.__tracktionListening.streams[index]?.length ?? 0, stream), { timeout: 12_000 })
		.toBeGreaterThan(nativeFrames.at(-1));
	const pcm = await page.evaluate(({ nativeFrames, stream }) =>
		nativeFrames.map(frame => globalThis.__tracktionListening.streams[stream][frame]), { nativeFrames, stream });
	for (const [index, frame] of nativeFrames.entries()) expect(pcm[index]).toBeCloseTo(expected(frame * rate), 4);
}

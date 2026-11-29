/* SPDX-License-Identifier: AGPL-3.0-only */

import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { savedCompressorAutomationProject, savedCompressorReference } from '../../native/soundscaper-tracktion/tests/saved_compressor_fixture.ts';
import { createSoundscaperProject } from '../../src/soundscaper/editor-project.ts';
import { tracktionAudioFixtureArchive } from '../helpers/tracktion-wide-rack-archive.ts';
import { resolveSoundscaperBrowserAssetsDirectory } from './helpers/production-build-paths.js';
import { createWavFixture, expect, test } from './audio-editor-test-fixtures.js';
import { addRackEffect, bootEditor, collectClientErrors, commitInput, disableNativeSavePicker,
	importFiles, openEffectsForTrack, waitForEditor, waitForProjectActivation } from './audio-editor-test-helpers.js';
import { persistedProject } from './helpers/complex-editing-workflows.js';
import { exportSamples } from './helpers/round2-audio-export.js';
import { chooseTrackMenuAction } from './helpers/track-menu.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';

// Counting render-thread blocks changes the realtime deadline being measured.
test.use({ browserCoverage: false, bypassCSP: true });

const OUTPUT_PROBE = `class DynamicsOutputProbe extends AudioWorkletProcessor {
	constructor() { super(); this.batch = []; }
	process(inputs) {
		const samples = inputs[0]?.[0];
		if (samples?.length) {
			let power = 0;
			for (const sample of samples) power += sample ** 2;
			this.batch.push({ time: currentTime, frames: samples.length, rms: Math.sqrt(power / samples.length) });
			if (this.batch.length === 32) { this.port.postMessage(this.batch); this.batch = []; }
		}
		return true;
	}
}
registerProcessor('dynamics-output-probe', DynamicsOutputProbe);`;

test('a live Compressor release edit preserves the already audible recording at unchanged lookahead geometry', async ({ page }) => {
	const probeName = `test-dynamics-output-${randomUUID()}.js`;
	const probePath = resolve(resolveSoundscaperBrowserAssetsDirectory(), probeName);
	// Chromium worklet fetches bypass Playwright routing. Serve the owned probe
	// from the disposable test site with Vite's normal origin/security headers.
	await writeFile(probePath, OUTPUT_PROBE);
	try {
		await installTracktionListeningCapture(page);
		await page.addInitScript(moduleUrl => {
			window.__round6DynamicsOutput = [];
			window.__round6DynamicsProbeError = null;
			const modules = new WeakMap();
			const connect = AudioNode.prototype.connect;
			AudioNode.prototype.connect = function (destination, ...ports) {
				const result = Reflect.apply(connect, this, [destination, ...ports]);
				if (destination === this.context.destination && this.context instanceof AudioContext) {
					const context = this.context;
					if (!modules.has(context)) modules.set(context, context.audioWorklet.addModule(moduleUrl));
					void modules.get(context).then(() => {
						const probe = new AudioWorkletNode(context, 'dynamics-output-probe');
						probe.port.onmessage = event => window.__round6DynamicsOutput.push(...event.data);
						Reflect.apply(connect, this, [probe, ...ports]);
						Reflect.apply(connect, probe, [context.destination]);
					}).catch(error => { window.__round6DynamicsProbeError = String(error); });
				}
				return result;
			};
		}, `/assets/${probeName}`);
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [createWavFixture({ name: 'continuous Compressor recording.wav',
			frequency: 1000, duration: 16, sampleRate: 48_000, channelCount: 1, channelAmplitudes: [.6] })]);
		// Verify the effect after activating a saved project in the normal editor.
		const projectId = await editor.getAttribute('data-project-id');
		await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
		await page.reload();
		await waitForEditor(page);
		await expect(editor).toHaveAttribute('data-project-id', projectId);
		await waitForProjectActivation(editor);
		const panel = await openEffectsForTrack(editor, 1);
		await addRackEffect(page, panel, 'track', 'Compressor');
		const dialog = page.getByRole('dialog', { name: 'Compressor', exact: true });
		for (const [name, value] of [['thresholdDb', '0'], ['makeupGainDb', '0'], ['kneeWidthDb', '0'], ['ratio', '1'], ['lookaheadMs', '200']]) {
			await commitInput(dialog.locator(`[data-effect-param="${name}"] input[type="number"]`), value);
		}
		const release = dialog.locator('[data-effect-param="releaseMs"] input[type="number"]');
		await editor.getByRole('button', { name: 'Play', exact: true }).press('Enter');
		await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0)).toBeGreaterThan(12_000);
		await expect.poll(() => page.evaluate(() => {
			if (window.__round6DynamicsProbeError) throw new Error(window.__round6DynamicsProbeError);
			return window.__round6DynamicsOutput.length;
		})).toBeGreaterThan(0);
		// Establish continuous output after graph startup and lookahead priming.
		await expect.poll(() => page.evaluate(() => {
			const samples = window.__round6DynamicsOutput;
			const last = samples.at(-1);
			const silence = samples.findLastIndex(sample => sample.rms <= .2);
			return last && samples[silence + 1] ? last.time - samples[silence + 1].time : 0;
		}), { timeout: 10_000 }).toBeGreaterThan(.3);
		const healthy = await page.evaluate(() => {
			const samples = window.__round6DynamicsOutput;
			return samples.filter(sample => sample.time >= samples.at(-1).time - .3);
		});
		expect(Math.min(...healthy.map(sample => sample.rms))).toBeGreaterThan(.2);
		const changedAt = await page.evaluate(() => window.__round6DynamicsOutput.at(-1).time);
		await commitInput(release, '101');
		await expect(release).toHaveValue('101');
		await expect.poll(() => page.evaluate(time => window.__round6DynamicsOutput.at(-1).time - time, changedAt)).toBeGreaterThan(.6);
		const changed = await page.evaluate(time => window.__round6DynamicsOutput.filter(sample => sample.time > time), changedAt);
		console.log('ordinary live Compressor edit native output', {
			beforeMinimumRms: Math.min(...healthy.map(sample => sample.rms)),
			afterMinimumRms: Math.min(...changed.map(sample => sample.rms)),
			lostFrames: changed.filter(sample => sample.rms < .01).reduce((sum, sample) => sum + sample.frames, 0),
		});
		expect(Math.min(...changed.map(sample => sample.rms))).toBeGreaterThan(.2);
		expect(await page.evaluate(() => ({ count: globalThis.__tracktionListening.streams.length,
			release: globalThis.__tracktionListening.rackEdits.at(-1)?.settings.releaseMs }))).toEqual({ count: 1, release: 101 });
		await editor.getByRole('button', { name: 'Stop', exact: true }).press('Enter');
	} finally {
		await rm(probePath, { force: true });
	}
});

test('a saved Compressor plays and exports its five authored controls in Tracktion', async ({ page }) => {
	const { project, source, pcm } = savedCompressorAutomationProject();
	const archive = await tracktionAudioFixtureArchive(project, [{ source: project.sources[0], pcm }], 'Saved Compressor automation');
	const errors = collectClientErrors(page);
	await disableNativeSavePicker(page);
	await installTracktionListeningCapture(page);
	await observeTracktionRenders(page);
	const editor = await bootEditor(page, '/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(archive);
	await expect(editor).toHaveAttribute('data-project-id', project.id, { timeout: 20_000 });
	await waitForProjectActivation(editor);
	const output = await exportSamples(page, editor);
	for (const [frame, expected] of savedCompressorReference) expect(output[frame]).toBeCloseTo(expected, 4);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: source.frameCount }]);
	const positions = savedCompressorReference.map(([frame]) => frame + 288);
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0), { timeout: 20_000 })
		.toBeGreaterThan(positions.at(-1));
	const played = await page.evaluate(frames => frames.map(frame => globalThis.__tracktionListening.streams[0][frame]), positions);
	for (const [index, [frame]] of savedCompressorReference.entries()) expect(played[index]).toBeCloseTo(output[frame], 4);
	expect(errors).toEqual([]);
});

test('a saved Compressor auditions and writes Touch and persists a live makeup edit', async ({ page }) => {
	test.setTimeout(60_000);
	const source = { id: 'tone', sampleRate: 48_000, frameCount: 720_000, channelCount: 2 };
	const strip = { kind: 'track', id: 'voice' };
	const effect = { id: 'old-compressor', type: 'compressor', enabled: true,
		params: { threshold: -18, knee: 0, ratio: 4, attack: .003, release: .04, makeupGain: 0 } };
	const project = createSoundscaperProject({ sources: [source],
		tracks: [{ id: strip.id, name: 'Voice', clipIds: ['clip'], effects: [effect] }],
		clips: [{ id: 'clip', sourceId: source.id, durationFrames: source.frameCount }],
		automationLanes: [{ id: 'threshold', address: { kind: 'effect', strip, effectId: effect.id, parameterId: 'threshold' },
			timebase: 'absolute-samples', points: [{ id: 'start', position: 0, value: -18 }], segments: [] }],
	});
	const pcm = [.25, -.25].map(level => new Float32Array(source.frameCount).fill(level));
	const archive = await tracktionAudioFixtureArchive(project, [{ source: project.sources[0], pcm }], 'Saved Compressor controls');
	await installTracktionListeningCapture(page);
	const errors = collectClientErrors(page);
	let editor = await bootEditor(page, '/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(archive);
	await expect(editor).toHaveAttribute('data-project-id', project.id, { timeout: 20_000 });
	await waitForProjectActivation(editor);
	const baseline = await persistedProject(page, project.id);
	const track = editor.locator('[data-track-row][data-track-id="voice"]');
	await chooseTrackMenuAction(page, editor, track, 'Add automation');
	await track.getByRole('combobox', { name: 'Automation parameter', exact: true }).selectOption({ label: 'Threshold' });
	await track.getByRole('combobox', { name: 'Automation mode', exact: true }).selectOption('touch');
	const openCompressor = async () => {
		const panel = await openEffectsForTrack(editor, 0);
		await panel.getByRole('group', { name: 'Compressor', exact: true }).getByRole('button', { name: 'Select effect', exact: true }).click();
		return page.getByRole('dialog', { name: 'Compressor', exact: true });
	};
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	const level = () => page.evaluate(() => {
		const pcm = globalThis.__tracktionListening.streams[0];
		return pcm?.length > 4096 ? Math.abs(pcm.at(-1)) : 0;
	});
	const hardKneeLevel = threshold => 10 ** ((threshold * .4 * .75 + 20 * Math.log10(.25) / 4) / 20);
	await expect.poll(level, { timeout: 20_000 }).toBeCloseTo(hardKneeLevel(-18), 4);
	const dialog = await openCompressor();
	const threshold = dialog.getByRole('slider', { name: /^Threshold:/u });
	await threshold.focus();
	await page.keyboard.down('Home');
	await expect(threshold).toHaveAttribute('aria-valuenow', '-100');
	await expect.poll(level).toBeCloseTo(hardKneeLevel(-100), 4);
	await page.keyboard.press('Escape');
	await page.keyboard.up('Home');
	await expect.poll(level).toBeCloseTo(hardKneeLevel(-18), 4);
	expect((await persistedProject(page, project.id)).automationLanes).toEqual(baseline.automationLanes);
	const makeup = dialog.getByRole('spinbutton', { name: 'Makeup gain', exact: true });
	await commitInput(makeup, '-12');
	await expect.poll(level).toBeCloseTo(hardKneeLevel(-18) * 10 ** (-12 / 20), 4);
	expect(await page.evaluate(() => ({ streams: globalThis.__tracktionListening.streams.length,
		makeup: globalThis.__tracktionListening.rackEdits.at(-1)?.settings.makeupGain }))).toEqual({ streams: 1, makeup: -12 });
	await threshold.focus();
	await page.keyboard.down('End');
	await expect(threshold).toHaveAttribute('aria-valuenow', '0');
	await page.keyboard.up('End');
	await expect.poll(async () => (await persistedProject(page, project.id)).automationLanes[0].points
		.some(({ id, value }) => id.startsWith('automation-capture-') && value === 0)).toBe(true);
	await editor.getByRole('button', { name: 'Stop', exact: true }).press('Enter');
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	await page.reload();
	editor = await waitForEditor(page);
	await waitForProjectActivation(editor);
	await expect((await openCompressor()).getByRole('spinbutton', { name: 'Makeup gain', exact: true })).toHaveValue('-12');
	expect(errors).toEqual([]);
});

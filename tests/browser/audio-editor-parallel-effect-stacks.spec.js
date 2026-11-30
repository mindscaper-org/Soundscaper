/* SPDX-License-Identifier: AGPL-3.0-only */

import { createWavFixture, expect, test } from './audio-editor-test-fixtures.js';
import {
	addRackEffect, bootEditor, chooseCommandAction, closeDialog, closeEffectsPanel, collectClientErrors,
	commitInput, importFiles, openEffectsForTrack, waitForEditor,
} from './audio-editor-test-helpers.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';

test.use({ browserCoverage: false, bypassCSP: true });

async function openProcessingPreferences(page, editor) {
	await chooseCommandAction(page, editor, 'Edit', 'Preferences');
	const preferences = page.getByRole('dialog', { name: 'Editor preferences', exact: true });
	await preferences.getByRole('tab', { name: /Audio settings$/u }).click();
	await expect(preferences.getByRole('checkbox', { name: 'Parallel effect stacks', exact: true })).toHaveCount(0);
	await preferences.getByRole('tab', { name: /Advanced$/u }).click();
	return preferences;
}

async function closeProcessingPreferences(preferences) {
	await preferences.getByRole('button', { name: 'Close', exact: true }).filter({ hasText: /^Close$/u }).click();
	await expect(preferences).toBeHidden();
}

async function observeTracktionWorkers(page) {
	await installTracktionListeningCapture(page);
	await page.addInitScript(() => {
		const probe = globalThis.__tracktionWorkerProbe = { limits: [], counts: [], playbacks: [], oldWorkers: 0 };
		const post = Worker.prototype.postMessage;
		Worker.prototype.postMessage = function (message, ...args) {
			if (message?.type === 'prepare' && message.plan?.tasks && Number.isInteger(message.workerIndex)) ++probe.oldWorkers;
			if (message?.request?.kind === 'setPlaybackWorkers') {
				probe.limits.push(message.request.workers);
				const handle = ({ data }) => {
					if (data?.id !== message.id) return;
					this.removeEventListener('message', handle);
					probe.counts.push(data.value?.workerCount);
				};
				this.addEventListener('message', handle);
			}
			if (message?.request?.kind === 'play' && message.audio?.output) {
				probe.playbacks.push({ frames: message.audio.pipelineFrames ?? null, cursor: new Int32Array(message.audio.output, 0, 2) });
			}
			return Reflect.apply(post, this, [message, ...args]);
		};
	});
}

test('processing settings live in Preferences and persist across reloads', async ({ page }) => {
	const editor = await bootEditor(page, '/embed/en/');
	let preferences = await openProcessingPreferences(page, editor);
	await expect(preferences.getByRole('checkbox', { name: 'Parallel effect stacks', exact: true })).not.toBeChecked();
	await expect(preferences.getByRole('combobox', { name: 'Worker limit', exact: true })).toHaveValue('parallel-stack-workers-auto');
	await preferences.getByRole('checkbox', { name: 'Parallel effect stacks', exact: true }).check();
	await preferences.getByRole('combobox', { name: 'Worker limit', exact: true }).selectOption('parallel-stack-workers-2');
	await preferences.getByRole('combobox', { name: 'Buffering', exact: true }).selectOption('parallel-stack-buffering-1536');
	await closeProcessingPreferences(preferences);
	await page.reload();
	preferences = await openProcessingPreferences(page, await waitForEditor(page));
	await expect(preferences.getByRole('checkbox', { name: 'Parallel effect stacks', exact: true })).toBeChecked();
	await expect(preferences.getByRole('combobox', { name: 'Worker limit', exact: true })).toHaveValue('parallel-stack-workers-2');
	await expect(preferences.getByRole('combobox', { name: 'Buffering', exact: true })).toHaveValue('parallel-stack-buffering-1536');
	await expect(preferences.getByText('Ready for the next playback', { exact: true })).toBeVisible();
	await preferences.getByRole('checkbox', { name: 'Parallel effect stacks', exact: true }).uncheck();
	await expect(preferences.getByText('Parallel processing is off', { exact: true })).toBeVisible();
});

test('Tracktion keeps parallel effected playback audible through a UI stall and changes limits while stopped', async ({ page }) => {
	test.setTimeout(75_000);
	await observeTracktionWorkers(page);
	const errors = collectClientErrors(page);
	const editor = await bootEditor(page, '/embed/en/');
	const sampleRate = 48_000;
	await importFiles(editor, [330, 660].map(frequency => createWavFixture({
		name: `${String(frequency)} Hz.wav`, duration: 12, frequency, sampleRate, channelCount: 1, channelAmplitudes: [.15],
	})));
	for (const index of [1, 2]) {
		const panel = await openEffectsForTrack(editor, index);
		await addRackEffect(page, panel, 'track', 'Tremolo');
		const effect = page.getByRole('dialog', { name: 'Tremolo', exact: true });
		await commitInput(effect.getByRole('spinbutton', { name: 'Depth', exact: true }), '75');
		await closeDialog(effect);
		await closeEffectsPanel(panel);
	}
	const play = async () => {
		await editor.getByRole('button', { name: 'Play', exact: true }).click();
		await expect(editor.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
		await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams.at(-1)?.length ?? 0)).toBeGreaterThan(8_192);
	};
	const stop = async () => {
		await editor.getByRole('button', { name: 'Stop', exact: true }).click();
		await expect(editor.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
	};
	let preferences = await openProcessingPreferences(page, editor);
	await preferences.getByRole('checkbox', { name: 'Parallel effect stacks', exact: true }).check();
	await preferences.getByRole('combobox', { name: 'Worker limit', exact: true }).selectOption('parallel-stack-workers-2');
	await preferences.getByRole('combobox', { name: 'Buffering', exact: true }).selectOption('parallel-stack-buffering-1536');
	await closeProcessingPreferences(preferences);
	await play();
	const consumed = await page.evaluate(() => {
		const { cursor } = globalThis.__tracktionWorkerProbe.playbacks[0];
		const before = Atomics.load(cursor, 1);
		const until = performance.now() + 500;
		while (performance.now() < until) { /* Starve the UI and leave the audio threads running. */ }
		return Atomics.load(cursor, 1) - before;
	});
	expect(consumed).toBeGreaterThan(17_000);
	preferences = await openProcessingPreferences(page, editor);
	await expect(preferences.getByRole('checkbox', { name: 'Parallel effect stacks', exact: true })).toBeDisabled();
	const workers = await page.evaluate(() => globalThis.__tracktionWorkerProbe.counts[0]);
	const logicalCpus = await page.evaluate(() => navigator.hardwareConcurrency);
	expect(workers).toBeGreaterThanOrEqual(logicalCpus > 1 ? 1 : 0);
	expect(workers).toBeLessThanOrEqual(2);
	await expect(preferences.getByText(`Parallel processing: ${String(workers)} workers active`, { exact: true })).toBeVisible();
	await closeProcessingPreferences(preferences);
	await stop();
	preferences = await openProcessingPreferences(page, editor);
	await preferences.getByRole('combobox', { name: 'Worker limit', exact: true }).selectOption('parallel-stack-workers-1');
	await preferences.getByRole('combobox', { name: 'Buffering', exact: true }).selectOption('parallel-stack-buffering-768');
	await closeProcessingPreferences(preferences);
	await play();
	await stop();
	preferences = await openProcessingPreferences(page, editor);
	await preferences.getByRole('checkbox', { name: 'Parallel effect stacks', exact: true }).uncheck();
	await closeProcessingPreferences(preferences);
	await play();
	await stop();
	const result = await page.evaluate(() => {
		const { limits, counts, playbacks, oldWorkers } = globalThis.__tracktionWorkerProbe;
		const energyAt = (samples, frequency) => {
			const step = 2 * Math.PI * frequency / 48_000;
			let re = 0;
			let im = 0;
			for (let frame = 0; frame < samples.length; ++frame) {
				re += samples[frame] * Math.cos(step * frame);
				im += samples[frame] * Math.sin(step * frame);
			}
			return 2 * Math.hypot(re, im) / samples.length;
		};
		const amplitudes = globalThis.__tracktionListening.streams.map(pcm => [330, 660].map(frequency => energyAt(pcm.slice(512, 8_192), frequency)));
		return { limits, counts, frames: playbacks.map(item => item.frames), oldWorkers, amplitudes };
	});
	expect(result.limits).toEqual([2, 1, 0]);
	expect(result.counts).toEqual([workers, Math.min(workers, 1), 0]);
	expect(result.frames).toEqual([1536, 768, null]);
	expect(result.oldWorkers).toBe(0);
	expect(result.amplitudes).toHaveLength(3);
	for (const pair of result.amplitudes) for (const amplitude of pair) {
		expect(amplitude).toBeGreaterThan(.045);
		expect(amplitude).toBeLessThan(.13);
	}
	expect(errors).toEqual([]);
});

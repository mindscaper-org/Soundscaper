/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import type { Page } from 'playwright-core';

import { legacySoundscaperArchive } from '../../native/soundscaper-tracktion/tests/legacy_project_fixture.ts';

type PlaybackWindow = Window & { tracktionOutputAnalyser?: AnalyserNode };

export async function verifyTracktionExistingUi(page: Page, webUrl?: URL): Promise<void> {
	const wasmRequests: string[] = [];
	page.on('request', (request) => {
		if (new URL(request.url()).pathname === '/tracktion/edit-core.wasm') wasmRequests.push(request.url());
	});
	if (webUrl) {
		await page.addInitScript(() => {
			Object.defineProperty(window, 'AudioWorkletNode', { value: new Proxy(window.AudioWorkletNode, {
				construct(target, args) {
					const node = Reflect.construct(target, args) as AudioWorkletNode;
					if (args[1] === 'soundscaper-tracktion-output') {
						const analyser = node.context.createAnalyser();
						node.connect(analyser);
						(window as PlaybackWindow).tracktionOutputAnalyser = analyser;
					}
					return node;
				},
			}) });
		});
		await page.goto(webUrl.href);
	}
	const editor = page.locator('#kw-audio-editor-design-system[data-audio-editor-bound="true"]');
	await editor.waitFor();
	const archive = await legacySoundscaperArchive({ automation: 'hold', durationFrames: 192_000 });
	await editor.locator('[data-aup4-input]').setInputFiles({ name: 'Tracktion transport.sscape', mimeType: 'application/zip',
		buffer: Buffer.from(await archive.arrayBuffer()) });
	await editor.getByText('<Lead>', { exact: true }).first().waitFor();
	await editor.and(page.locator(':not([data-project-activation-pending])')).waitFor();
	assert.equal(wasmRequests.length, 0, 'Loading the editor and its timeline defers Tracktion');
	const playhead = editor.locator('[data-playhead]');
	await playhead.press('Home');
	await playhead.press('Shift+ArrowRight');
	const origin = 4_800;
	await playhead.and(page.locator(`[aria-valuenow="${origin}"]`)).waitFor();
	const play = editor.getByRole('button', { name: 'Play', exact: true });
	const pause = editor.getByRole('button', { name: 'Pause', exact: true });
	await play.click();
	if (webUrl) {
		await page.waitForFunction(() => {
			const analyser = (window as PlaybackWindow).tracktionOutputAnalyser;
			if (!analyser) return false;
			const samples = new Float32Array(analyser.fftSize);
			analyser.getFloatTimeDomainData(samples);
			return samples.some((sample) => Math.abs(sample) > 0.035);
		});
		assert.ok(wasmRequests.length, 'The existing transport started the WASM engine');
	}
	await pause.waitFor();
	await page.waitForFunction((from) => Number(document.querySelector('[data-playhead]')?.getAttribute('aria-valuenow')) > from, origin);
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();
	await play.waitFor();
	assert.equal(Number(await playhead.getAttribute('aria-valuenow')), origin, 'Stop returns to the original editing cursor');
	if (!webUrl) {
		await verifyNativeWorkers(page, editor);
		assert.equal(wasmRequests.length, 0, 'Electron uses the native peer');
	}
}

async function verifyNativeWorkers(page: Page, editor: ReturnType<Page['locator']>): Promise<void> {
	const openProcessing = async () => {
		await editor.getByRole('menuitem', { name: 'Edit', exact: true }).press('Enter');
		await page.getByRole('menu', { name: 'Edit', exact: true }).getByRole('menuitem', { name: /^Preferences/u }).click();
		const preferences = page.getByRole('dialog', { name: 'Editor preferences', exact: true });
		await preferences.getByRole('tab', { name: /Advanced$/u }).click();
		return preferences;
	};
	const closeProcessing = async (preferences: Awaited<ReturnType<typeof openProcessing>>) => {
		await preferences.getByRole('button', { name: 'Close', exact: true }).filter({ hasText: /^Close$/u }).click();
		await preferences.waitFor({ state: 'hidden' });
	};
	let preferences = await openProcessing();
	await preferences.getByRole('checkbox', { name: 'Parallel effect stacks', exact: true }).check();
	await preferences.getByRole('combobox', { name: 'Worker limit', exact: true }).selectOption('parallel-stack-workers-2');
	await closeProcessing(preferences);
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await editor.getByRole('button', { name: 'Pause', exact: true }).waitFor();
	preferences = await openProcessing();
	await preferences.getByText(/^Parallel processing: [012] workers active$/u).waitFor();
	assert.equal(await preferences.getByRole('checkbox', { name: 'Parallel effect stacks', exact: true }).isDisabled(), true);
	await closeProcessing(preferences);
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();
}

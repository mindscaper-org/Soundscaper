/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import type { Page } from 'playwright-core';

type RecordingTestWindow = Window & { tracktionRecordingTest?: { chunks: number; peak: number; browserRequests: number } };

export async function verifyTracktionDesktopRecording(page: Page): Promise<void> {
	const editor = page.locator('#kw-audio-editor-design-system[data-audio-editor-bound="true"]');
	await editor.and(page.locator('[data-editor-ready="true"]:not([data-project-activation-pending])')).waitFor();
	await page.evaluate(() => {
		const samples = { chunks: 0, peak: 0, browserRequests: 0 };
		(window as RecordingTestWindow).tracktionRecordingTest = samples;
		Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true,
			value: new Proxy(navigator.mediaDevices.getUserMedia, { apply() {
				samples.browserRequests++;
				return Promise.reject(new Error('The native recording test supplies its microphone through Tracktion.'));
			} }),
		});
		window.AudioWorkletNode = new Proxy(window.AudioWorkletNode, {
			construct(target, args) {
				const node = Reflect.construct(target, args) as AudioWorkletNode;
				if (args[1] !== 'kw-audio-recorder') return node;
				node.port.addEventListener('message', ({ data }) => {
					if (data?.type !== 'audio-chunk') return;
					samples.chunks++;
					for (const channel of data.channels as Float32Array[]) {
						for (const sample of channel) samples.peak = Math.max(samples.peak, Math.abs(sample));
					}
				});
				node.port.start();
				return node;
			},
		});
	});
	const record = editor.locator('[data-transport="record"] .kw-audio-editor__split-button-main button');
	await record.click();
	const running = record.and(page.getByRole('button', { name: 'Pause recording', exact: true }));
	const failure = editor.locator('[data-editor-status][data-state="error"]');
	await running.or(failure).first().waitFor({ timeout: 12_000 });
	assert.deepEqual(await failure.allTextContents(), []);
	await editor.locator('[data-clip-id^="recording-preview-"]').waitFor();
	await page.waitForFunction(() => {
		const result = (window as RecordingTestWindow).tracktionRecordingTest;
		return result && result.chunks >= 2 && result.peak > 0.03;
	}, undefined, { timeout: 10_000 });
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();
	await editor.and(page.locator('[data-clip-count="1"]')).waitFor();
	await editor.locator('[data-save-state][data-state="saved"]').waitFor();
	const result = await page.evaluate(() => (window as RecordingTestWindow).tracktionRecordingTest);
	assert.equal(result?.browserRequests, 0, 'Desktop recording should receive its audio from the native Tracktion input.');
	await editor.getByRole('menuitem', { name: 'Edit', exact: true }).press('Enter');
	await page.getByRole('menu', { name: 'Edit', exact: true }).getByRole('menuitem', { name: /^Undo(?:\s|$)/u }).first().click();
	await editor.and(page.locator('[data-clip-count="0"]')).waitFor();
	await editor.getByRole('menuitem', { name: 'Edit', exact: true }).press('Enter');
	await page.getByRole('menu', { name: 'Edit', exact: true }).getByRole('menuitem', { name: /^Redo(?:\s|$)/u }).first().click();
	await editor.and(page.locator('[data-clip-count="1"]')).waitFor();
}

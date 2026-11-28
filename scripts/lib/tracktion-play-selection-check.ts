/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import type { Page } from 'playwright-core';

import { legacySoundscaperArchive } from '../../native/soundscaper-tracktion/tests/legacy_project_fixture.ts';

type SelectionWindow = Window & { tracktionSelectionTest?: { started?: [number, number]; ended?: number } };

export async function verifyTracktionPlaySelection(page: Page, url?: URL): Promise<void> {
	if (url) {
		await page.addInitScript(() => {
			const selection: NonNullable<SelectionWindow['tracktionSelectionTest']> = {};
			(window as SelectionWindow).tracktionSelectionTest = selection;
			window.Worker = new Proxy(window.Worker, { construct(target, args) {
				const worker = Reflect.construct(target, args) as Worker;
				if (!String(args[0]).endsWith('/tracktion/tracktion-project-worker.js')) return worker;
				const post = worker.postMessage.bind(worker);
				worker.postMessage = (message, transfer?: Transferable[] | StructuredSerializeOptions) => {
					if (message.request?.kind === 'playSelection') selection.started = [message.request.start, message.request.end];
					if (Array.isArray(transfer)) post(message, transfer);
					else post(message, transfer);
				};
				worker.addEventListener('message', ({ data }) => {
					if (data.playbackEnded) selection.ended = data.transport.frame;
				});
				return worker;
			} });
		});
		await page.goto(url.href);
	}
	const editor = page.locator('#kw-audio-editor-design-system[data-audio-editor-bound="true"]');
	await editor.waitFor();
	const previousProject = await editor.getAttribute('data-project-id');
	const archive = await legacySoundscaperArchive({ automation: 'hold', selection: { startFrame: 4_101, endFrame: 19_203 } });
	await editor.locator('[data-aup4-input]').setInputFiles({ name: 'Selected frames.sscape', mimeType: 'application/zip',
		buffer: Buffer.from(await archive.arrayBuffer()) });
	await page.waitForFunction((previous) => {
		const current = document.querySelector('#kw-audio-editor-design-system')?.getAttribute('data-project-id');
		return current && current !== previous;
	}, previousProject);
	await editor.getByText('<Lead>', { exact: true }).first().waitFor();
	await editor.and(page.locator(':not([data-project-activation-pending])')).waitFor();
	await editor.evaluate((element) => {
		const observer = new MutationObserver(() => {
			if (element.querySelector('[data-transport="play"] button[aria-label="Pause"]')) {
				element.setAttribute('data-tracktion-test-played-selection', 'true');
				observer.disconnect();
			}
		});
		observer.observe(element, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-label'] });
	});
	await editor.getByRole('button', { name: 'Play options', exact: true }).click();
	const playSelection = page.getByRole('menu', { name: 'Play options', exact: true })
		.getByRole('menuitem', { name: /^Play selection(?:\s|$)/u });
	await playSelection.click();
	const played = editor.and(page.locator('[data-tracktion-test-played-selection="true"]'));
	const rejected = editor.locator('[data-editor-status][data-state="error"]');
	await played.or(rejected).first().waitFor();
	assert.deepEqual(await rejected.allTextContents(), [], 'The existing Play Selection command must reach Tracktion.');
	await editor.getByRole('button', { name: 'Play', exact: true }).waitFor();
	await editor.locator('[data-playhead][aria-valuenow="19203"]').waitFor();
	if (url) {
		await page.waitForFunction(() => (window as SelectionWindow).tracktionSelectionTest?.ended !== undefined);
		const observed = await page.evaluate(() => (window as SelectionWindow).tracktionSelectionTest);
		assert.deepEqual(observed, { started: [4_101, 19_203], ended: 19_203 });
	}
}

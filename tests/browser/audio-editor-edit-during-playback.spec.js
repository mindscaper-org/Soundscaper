/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, halfMinuteTone, test } from './audio-editor-test-fixtures.js';
import { bootEditor, clipByName, collectClientErrors, importFiles } from './audio-editor-test-helpers.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';

test.use({ bypassCSP: true });

test('a clip move keeps Tracktion playing through the edit and a selection change', async ({ page }) => {
	await installTracktionListeningCapture(page);
	await page.addInitScript(() => {
		const playback = { opens: 0, moves: 0, applied: 0, held: false };
		const pending = [];
		globalThis.__editingPlayback = playback;
		globalThis.__releaseEditingPlayback = () => {
			playback.held = false;
			for (const release of pending.splice(0)) release();
		};
		const post = Worker.prototype.postMessage;
		Worker.prototype.postMessage = function (message, ...ports) {
			const kind = message?.request?.kind;
			if (kind === 'openPlaybackArchive') playback.opens += 1;
			const send = () => Reflect.apply(post, this, [message, ...ports]);
			if (kind !== 'moveClip') return send();
			playback.moves += 1;
			const acknowledged = ({ data }) => {
				if (data?.id !== message.id) return;
				this.removeEventListener('message', acknowledged);
				playback.applied = data.value?.placedClip?.clip.start ?? 0;
			};
			this.addEventListener('message', acknowledged);
			if (playback.held) pending.push(send);
			else send();
		};
	});
	const errors = collectClientErrors(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await importFiles(editor, [halfMinuteTone]);
	const clip = clipByName(editor, halfMinuteTone.name);
	await clip.press('Enter');
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	const pause = editor.getByRole('button', { name: 'Pause', exact: true });
	await expect(pause).toBeVisible();
	const pcmCount = () => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0);
	await expect.poll(pcmCount).toBeGreaterThan(2_048);
	const opens = await page.evaluate(() => {
		globalThis.__editingPlayback.held = true;
		return globalThis.__editingPlayback.opens;
	});
	const box = await clip.boundingBox();
	expect(box).not.toBeNull();
	await page.mouse.move(box.x + 28, box.y + 12);
	await page.mouse.down();
	await page.mouse.move(box.x + 508, box.y + 12, { steps: 5 });
	await expect.poll(async () => (await clip.boundingBox())?.x ?? 0).toBeGreaterThan(box.x + 20);
	expect(await page.evaluate(() => globalThis.__editingPlayback.moves)).toBe(0);
	await page.mouse.up();
	await expect.poll(() => page.evaluate(() => globalThis.__editingPlayback.moves)).toBe(1);
	const before = await pcmCount();
	await clip.press('Enter');
	await expect(pause).toBeVisible();
	await expect.poll(pcmCount).toBeGreaterThan(before + 4_096);
	const amplitude = () => page.evaluate(() => Math.max(...globalThis.__tracktionListening.streams[0].slice(-2_048).map(Math.abs)));
	expect(await amplitude()).toBeGreaterThan(.05);
	await page.evaluate(() => globalThis.__releaseEditingPlayback());
	await expect.poll(() => page.evaluate(() => globalThis.__editingPlayback.applied)).toBeGreaterThan(0);
	const after = await pcmCount();
	await expect.poll(pcmCount).toBeGreaterThan(after + 8_192);
	await expect.poll(amplitude).toBeLessThan(.001);
	await expect.poll(amplitude, { timeout: 12_000 }).toBeGreaterThan(.05);
	await expect(pause).toBeVisible();
	expect(await page.evaluate(() => ({ ...globalThis.__editingPlayback, streams: globalThis.__tracktionListening.streams.length })))
		.toMatchObject({ opens, moves: 1, streams: 1 });
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();
	await editor.getByRole('button', { name: 'Undo', exact: true }).click();
	await expect.poll(async () => (await clip.boundingBox())?.x ?? 0).toBeCloseTo(box.x, 0);
	await editor.getByRole('button', { name: 'Redo', exact: true }).click();
	await expect.poll(async () => (await clip.boundingBox())?.x ?? 0).toBeGreaterThan(box.x + 20);
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect(pause).toBeVisible();
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();
	expect(errors).toEqual([]);
});

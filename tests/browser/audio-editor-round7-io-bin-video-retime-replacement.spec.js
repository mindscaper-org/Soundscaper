/* SPDX-License-Identifier: AGPL-3.0-only */

import { writeFile } from 'node:fs/promises';
import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseNestedCommandAction, dockWorkspacePanel } from './audio-editor-test-helpers.js';
import { createDeterministicSilentVideoFixture } from './fixtures/deterministic-av-media.js';
import { videoRetimePreviewMedia } from './fixtures/video-retime-preview-media.js';
import { FRAMESCAPER_DATABASE_NAME } from './helpers/editor-databases.js';

for (const frozen of [false, true]) test(`ordinary shorter bin replacement preserves ${frozen ? 'the authored frozen occurrence' : 'continuous video'}`, async ({ page }, testInfo) => {
	const editor = await bootEditor(page, '/framescaper/embed/en/');
	await editor.locator('[data-project-bin-input]').setInputFiles(createDeterministicSilentVideoFixture('original.webm'));
	const card = editor.locator('[data-project-bin-item]').first();
	await expect(card).toBeVisible();
	const oldSourceId = await card.getAttribute('data-source-id');
	await card.getByRole('button', { name: /Add to timeline/u }).click();
	await expect(editor).toHaveAttribute('data-clip-count', '1');
	const clip = editor.getByRole('group', { name: /^Video clip:/u }).first();
	const clipId = await clip.getAttribute('data-clip-id');
	if (frozen) {
		await clip.focus(); await clip.press('Enter');
		await chooseNestedCommandAction(page, editor, 'Edit', ['Audio clips', 'Video retime']);
		const dialog = page.getByRole('dialog', { name: 'Video retime', exact: true });
		await dialog.getByRole('textbox', { name: 'Source frame', exact: true }).fill('2');
		await dialog.getByRole('button', { name: 'Apply freeze', exact: true }).click();
		await expect(dialog.getByRole('status').last()).toHaveText('Video retime updated.');
		await dialog.getByRole('button', { name: 'Close', exact: true }).click();
	}
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	const projectId = await editor.getAttribute('data-project-id');
	const original = await savedOccurrence(page, projectId, clipId);
	expect(original.frozen).toBe(frozen);
	await card.getByRole('button', { name: /More file actions/u }).click();
	const picking = page.waitForEvent('filechooser');
	await page.getByRole('menuitem', { name: 'Replace', exact: true }).click();
	const replacement = testInfo.outputPath(videoRetimePreviewMedia.file.name);
	await writeFile(replacement, videoRetimePreviewMedia.file.buffer);
	await (await picking).setFiles(replacement);
	const choice = page.locator('[data-project-bin-replacement-dialog]');
	// Native media preparation uses the import deadline, then releases editing.
	await expect(choice).toBeVisible({ timeout: 15_000 });
	await expect(editor).not.toHaveAttribute('data-edit-block-reason', 'importing');
	await choice.getByRole('button', { name: 'Keep timeline spacing', exact: true }).click();
	await expect(card).not.toHaveAttribute('data-source-id', oldSourceId);
	await expect(editor).toHaveAttribute('data-clip-count', '1');
	await expect(clip).toHaveAttribute('data-clip-id', clipId);
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	const replaced = await savedOccurrence(page, projectId, clipId);
	expect(replaced).toEqual({ source: await card.getAttribute('data-source-id'), count: 4, duration: 8,
		frozen, curveEnd: frozen ? 8 : null, curveSource: frozen ? { num: 41, den: 14 } : null });
	await editor.getByRole('button', { name: 'Undo', exact: true }).click();
	await expect(card).toHaveAttribute('data-source-id', oldSourceId);
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	expect(await savedOccurrence(page, projectId, clipId)).toEqual(original);
	await editor.getByRole('button', { name: 'Redo', exact: true }).click();
	await expect(card).not.toHaveAttribute('data-source-id', oldSourceId);
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	expect(await savedOccurrence(page, projectId, clipId)).toEqual(replaced);
});

test('docking the Project Bin during preparation keeps the shorter-video replacement review', async ({ page }) => {
	const editor = await bootEditor(page, '/framescaper/embed/en/');
	await editor.locator('[data-project-bin-input]').setInputFiles(createDeterministicSilentVideoFixture('original.webm'));
	const card = editor.locator('[data-project-bin-item]').first();
	await expect(card).toBeVisible();
	const original = await card.getAttribute('data-source-id');
	await card.getByRole('button', { name: /Add to timeline/u }).click();
	await expect(editor).toHaveAttribute('data-clip-count', '1');
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	const oldInput = await editor.locator('[data-project-bin-replacement-input]').elementHandle();
	const name = 'held-shorter-video.webm';
	const held = await holdReplacementRead(page, name);
	try {
		await card.getByRole('button', { name: /More file actions/u }).click();
		const picker = page.waitForEvent('filechooser');
		await page.getByRole('menuitem', { name: 'Replace', exact: true }).click();
		await (await picker).setFiles({ ...videoRetimePreviewMedia.file, name });
		await expect.poll(() => held.evaluate(state => state.entered)).toBe(true);
		await expect(editor).toHaveAttribute('data-edit-block-reason', 'importing');
		await dockWorkspacePanel(editor, 'project-bin', 'left');
		await expect.poll(() => oldInput.evaluate(node => node.isConnected)).toBe(false);
	} finally {
		await held.evaluate(state => state.release());
		await held.dispose();
	}
	await expect(editor).not.toHaveAttribute('data-edit-block-reason', 'importing');
	const choice = page.getByRole('alertdialog', { name: 'Replacement file is shorter', exact: true });
	await expect(choice).toBeVisible();
	await expect.poll(() => storedVideoSources(page)).toHaveLength(2);
	await expect(card).toHaveAttribute('data-source-id', original);
	await choice.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(choice).toBeHidden();
	await expect.poll(() => storedVideoSources(page)).toEqual([original]);
	await expect(editor).toHaveAttribute('data-clip-count', '1');
});

async function holdReplacementRead(page, name) {
	return page.evaluateHandle(name => {
		const held = new WeakSet();
		let release;
		const pending = new Promise(resolve => { release = resolve; });
		const { slice, stream, arrayBuffer } = Blob.prototype;
		const matches = blob => held.has(blob) || blob instanceof File && blob.name === name;
		const state = { entered: false, release() {
			release();
			Object.assign(Blob.prototype, { slice, stream, arrayBuffer });
		} };
		Blob.prototype.slice = function (...args) {
			const result = slice.apply(this, args);
			if (matches(this)) held.add(result);
			return result;
		};
		Blob.prototype.arrayBuffer = async function (...args) {
			if (matches(this)) { state.entered = true; await pending; }
			return arrayBuffer.apply(this, args);
		};
		Blob.prototype.stream = function (...args) {
			const source = stream.apply(this, args);
			if (!matches(this)) return source;
			let reader;
			return new ReadableStream({
				async pull(controller) {
					state.entered = true;
					await pending;
					reader ??= source.getReader();
					const chunk = await reader.read();
					if (chunk.done) { reader.releaseLock(); controller.close(); }
					else controller.enqueue(chunk.value);
				},
				cancel(reason) { return reader ? reader.cancel(reason) : source.cancel(reason); },
			}, { highWaterMark: 0 });
		};
		return state;
	}, name);
}

async function storedVideoSources(page) {
	return page.evaluate(async databaseName => {
		const result = request => new Promise((resolve, reject) => {
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		const database = await result(indexedDB.open(databaseName));
		try {
			const keys = await result(database.transaction('mediaAssets', 'readonly').objectStore('mediaAssets').getAllKeys());
			return keys.filter(id => typeof id === 'string' && id.startsWith('video-source-'));
		} finally { database.close(); }
	}, FRAMESCAPER_DATABASE_NAME);
}

async function savedOccurrence(page, projectId, clipId) {
	return page.evaluate(async ({ databaseName, projectId, clipId }) => {
		const result = request => new Promise((resolve, reject) => {
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		const database = await result(indexedDB.open(databaseName));
		try {
			const project = await result(database.transaction(['projects'], 'readonly').objectStore('projects').get(projectId));
			const video = project.clips.find(item => item.id === clipId);
			return { source: video.sourceId, count: video.sourceFrameCount, duration: video.sequenceFrameCount,
				frozen: video.retimeMap?.segments.every(segment => segment.mode === 'freeze') ?? false,
				curveEnd: video.retimeMap?.points.at(-1)?.outerFrame ?? null,
				curveSource: video.retimeMap?.points[0]?.sourceFrame ?? null };
		} finally { database.close(); }
	}, { databaseName: FRAMESCAPER_DATABASE_NAME, projectId, clipId });
}

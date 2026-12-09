/* SPDX-License-Identifier: AGPL-3.0-only */
import type { Page } from '@playwright/test';
import { prepareMotionMedia } from '../../src/common/editor/motion-media-import.ts';
import { motionColor, motionVector } from '../../src/common/editor/motion-property.ts';
import { createMotionLayer, createMotionscaperProject } from '../../src/motionscaper/editor-project.ts';
import { exportMotionscaperArchive } from '../../src/motionscaper/editor-scape.ts';
import { motionWavFixture } from '../helpers/motion-media-fixture.ts';
import { expect, test } from './helpers/browser-coverage-fixture.js';

async function menu(page: Page, top: string, command: string): Promise<void> {
	await page.getByRole('menuitem', { name: top, exact: true }).click();
	await page.getByRole('menuitem', { name: command, exact: true }).click();
}

async function audioStudy() {
	const body = new Blob([motionWavFixture(2, 48000)], { type: 'audio/wav' });
	const { asset } = await prepareMotionMedia(body, { id: 'sound', name: 'Audio.wav' });
	const root = createMotionscaperProject({ id: 'audio-canvas', compositionId: 'main', title: 'Canvas audio study', width: 100, height: 100, durationFrames: 12 });
	const layer = createMotionLayer({ id: 'driven', name: 'Audio-driven Card', durationFrames: 12, content: { kind: 'solid', color: motionColor([1, 0, 0, 1]), size: motionVector([20, 20]) } });
	const independent = { ...layer, id: 'static', name: 'Static Card', transform: { ...layer.transform, position: motionVector([20, 20, 0]) } };
	const position = {
		...motionVector([50, 50, 0]), expression: { source: '[50 + audioAmplitude("sound", time, 0.02), 50, 0]', enabled: true, references: [] },
	};
	const project = { ...root, assets: [asset], compositions: [{ ...root.compositions[0]!, layers: [{ ...layer, transform: { ...layer.transform, position } }, independent] }] };
	const archive = await exportMotionscaperArchive(project, () => body);
	if (!archive) throw new Error('Missing audio geometry project archive.');
	return Buffer.from(await archive.arrayBuffer());
}

test('Composition Canvas retains exact audio-driven geometry across seeks and edits an independent layer', async ({ page }) => {
	const buffer = await audioStudy();
	await page.goto('/embed/en/');
	await menu(page, 'File', 'Open');
	await page.getByLabel('Scape project (.mscape, .fscape, .sscape)', { exact: true }).setInputFiles({ name: 'Audio canvas.mscape', mimeType: 'application/zip', buffer });
	await expect(page.locator('[data-motion-project-title]')).toHaveText('Canvas audio study');
	await menu(page, 'View', 'Composition Canvas');
	const dialog = page.getByRole('dialog', { name: 'Composition Canvas', exact: true });
	const layer = dialog.getByLabel('Canvas layer', { exact: true });
	await layer.selectOption({ label: 'Audio-driven Card' });
	const selected = dialog.locator('[data-motion-canvas-selected]');
	const frame = dialog.getByLabel('Frame', { exact: true });
	const expected = [[0, 50.19730719704279], [1, 50.29211289920536], [2, 50.28404497272287], [3, 50.28444993146266], [1, 50.29211289920536]] as const;
	for (const [value, x] of expected) {
		await frame.fill(String(value));
		await expect(dialog.getByText(`Preview ready · ${value}`, { exact: true })).toBeVisible();
		await expect.poll(async () => Number(await selected.getAttribute('data-motion-anchor-x'))).toBeCloseTo(x, 8);
	}
	await layer.selectOption({ label: 'Static Card' });
	const move = dialog.getByRole('button', { name: 'Move selected layer', exact: true });
	await move.press('ArrowRight');
	await expect(selected).toHaveAttribute('data-motion-anchor-x', '21');
	await dialog.getByRole('button', { name: 'Undo', exact: true }).click();
	await expect(selected).toHaveAttribute('data-motion-anchor-x', '20');
});

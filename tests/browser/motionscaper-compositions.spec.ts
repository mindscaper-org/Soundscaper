/* SPDX-License-Identifier: AGPL-3.0-only */
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/browser-coverage-fixture.js';
import { motionWavFixture } from '../helpers/motion-media-fixture.ts';
import { motionColor } from '../../src/common/editor/motion-property.ts';
import { motionRectanglePath } from '../../src/common/editor/motion-shape-primitives.ts';
import { createMotionLayer, createMotionscaperProject } from '../../src/motionscaper/editor-project.ts';
import { exportMotionscaperArchive } from '../../src/motionscaper/editor-scape.ts';
async function menu(page: Page, top: string, command: string): Promise<void> { await page.getByRole('menuitem', { name: top, exact: true }).click(); await page.getByRole('menuitem', { name: command, exact: true }).click(); }
async function close(page: Page): Promise<void> { await expect(page.getByRole('button', { name: 'Close', exact: true }).last()).toBeEnabled(); await page.keyboard.press('Escape'); await expect(page.getByRole('dialog')).toHaveCount(0); }
test('additional compositions receive explicitly targeted layers and media and render through nested references', async ({ page }: { page: Page }) => {
	await page.goto('/embed/en/'); await menu(page, 'File', 'New Composition'); await page.getByLabel('Project title', { exact: true }).fill('Main'); await page.getByLabel('Width', { exact: true }).fill('64'); await page.getByLabel('Height', { exact: true }).fill('64'); await page.getByLabel('Duration in frames', { exact: true }).fill('60');
	await page.getByRole('button', { name: 'Create', exact: true }).click(); await expect(page.getByRole('dialog')).toHaveCount(0); await menu(page, 'File', 'Compositions'); const manager = page.getByRole('dialog', { name: 'Compositions', exact: true });
	await manager.getByLabel('Composition name', { exact: true }).fill('Child'); await manager.getByLabel('Width', { exact: true }).fill('32'); await manager.getByLabel('Height', { exact: true }).fill('32'); await manager.getByLabel('Frame rate numerator', { exact: true }).fill('24'); await manager.getByLabel('Duration in frames', { exact: true }).fill('12'); await manager.getByRole('button', { name: 'Create Empty Composition', exact: true }).click();
	await expect(manager.getByRole('combobox', { name: 'Composition', exact: true }).locator('option')).toHaveCount(2); await expect(manager.getByLabel('Composition name', { exact: true })).toHaveValue('Child'); await close(page);
	await menu(page, 'Layer', 'New Solid'); await page.getByRole('combobox', { name: 'Target composition', exact: true }).selectOption({ label: 'Child' }); await expect(page.getByLabel('Width', { exact: true })).toHaveValue('32'); await page.getByLabel('Fill color', { exact: true }).fill('#ff0000'); await page.getByRole('button', { name: 'Create', exact: true }).click(); await expect(page.getByRole('dialog')).toHaveCount(0);
	await menu(page, 'File', 'Import Media'); await page.getByRole('combobox', { name: 'Target composition', exact: true }).selectOption({ label: 'Child' }); await page.getByLabel('Media file', { exact: true }).setInputFiles({ name: 'Tone.wav', mimeType: 'audio/wav', buffer: Buffer.from(motionWavFixture()) }); await expect(page.getByRole('dialog')).toHaveCount(0);
	await menu(page, 'View', 'Timeline'); const timeline = page.getByRole('dialog', { name: 'Timeline', exact: true }); await expect(timeline.locator('[data-motion-layer-row]')).toHaveCount(0); await timeline.getByRole('combobox', { name: 'Composition', exact: true }).selectOption({ label: 'Child' }); await expect(timeline.locator('[data-motion-layer-row]')).toHaveCount(1); await expect(timeline.locator('[data-motion-audio-editor]')).toHaveCount(1); await close(page);
	await menu(page, 'File', 'Compositions'); await manager.getByRole('combobox', { name: 'Composition', exact: true }).selectOption({ label: 'Child' }); await manager.getByLabel('Composition name', { exact: true }).fill('Renamed child'); await manager.getByRole('button', { name: 'Apply Composition Settings', exact: true }).click(); await manager.getByRole('button', { name: 'Add Precomposition Layer', exact: true }).click(); await close(page);
	await menu(page, 'View', 'Composition Preview'); const canvas = page.getByRole('dialog').locator('canvas'); await expect(canvas).toHaveAttribute('data-motion-frame', '0'); expect(await canvas.evaluate((element: HTMLCanvasElement) => Array.from(element.getContext('2d')!.getImageData(8, 8, 1, 1).data))).toEqual([255, 0, 0, 255]); await close(page);
	await menu(page, 'File', 'Save'); await expect(page.locator('[data-motion-save-status]')).toHaveText('Saved on this device'); await page.reload(); await menu(page, 'File', 'Project Library'); await page.getByRole('button', { name: 'Main', exact: true }).click(); await menu(page, 'File', 'Compositions'); await expect(manager.getByRole('combobox', { name: 'Composition', exact: true }).locator('option')).toHaveText(['Main', 'Renamed child']);
	await manager.getByRole('combobox', { name: 'Composition', exact: true }).selectOption({ label: 'Renamed child' }); await manager.getByRole('button', { name: 'Remove Composition', exact: true }).click(); await expect(manager.getByRole('alert')).toBeVisible(); await expect(manager.getByRole('combobox', { name: 'Composition', exact: true }).locator('option')).toHaveCount(2);
});

test('nesting a composition preserves its unapplied settings draft', async ({ page }) => {
	await page.goto('/embed/en/');
	await menu(page, 'File', 'New Composition');
	await page.getByLabel('Project title', { exact: true }).fill('Parent');
	await page.getByRole('button', { name: 'Create', exact: true }).click();
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await menu(page, 'File', 'Compositions');
	const manager = page.getByRole('dialog', { name: 'Compositions', exact: true });
	const name = manager.getByLabel('Composition name', { exact: true });
	const width = manager.getByLabel('Width', { exact: true });
	await name.fill('Child');
	await manager.getByRole('button', { name: 'Create Empty Composition', exact: true }).click();
	await expect(manager.getByRole('combobox', { name: 'Composition', exact: true }).getByRole('option', { name: 'Child', exact: true })).toBeAttached();
	await name.fill('Child with draft edits');
	await width.fill('640');
	const nest = manager.getByRole('button', { name: 'Add Precomposition Layer', exact: true });
	await nest.click();
	await expect(nest).toBeEnabled();
	await expect(manager.getByRole('alert')).toHaveCount(0);
	await expect(name).toHaveValue('Child with draft edits');
	await expect(width).toHaveValue('640');
	await manager.getByRole('button', { name: 'Apply Composition Settings', exact: true }).click();
	await expect(manager.getByRole('combobox', { name: 'Composition', exact: true }).getByRole('option', { name: 'Child with draft edits', exact: true })).toBeAttached();
	await manager.getByRole('button', { name: 'Undo', exact: true }).click();
	await expect(name).toHaveValue('Child');
});

async function openSharedLayerArchive(page: Page): Promise<void> {
	const base = createMotionscaperProject({ id: 'p', title: 'First', compositionId: 'first', width: 100, height: 100, durationFrames: 30 });
	const composition = base.compositions[0]!;
	const shape = createMotionLayer({ id: 'shared', name: 'Shape', durationFrames: 30, content: { kind: 'shapes', shapes: [
		{ id: 'box', path: motionRectanglePath({ x: 0, y: 0, width: 20, height: 20 }), fill: motionColor([1, 0, 0, 1]), stroke: null },
	] } });
	const archive = await exportMotionscaperArchive({ ...base, compositions: [
		{ ...composition, layers: [shape] }, { ...composition, id: 'second', name: 'Second', layers: [shape] },
	] }, () => null);
	if (!archive) throw new Error('Missing composition archive fixture.');
	await page.goto('/embed/en/');
	await menu(page, 'File', 'Open');
	await page.getByLabel('Scape project (.mscape, .fscape, .sscape)', { exact: true }).setInputFiles({ name: 'shared.mscape', mimeType: 'application/zip', buffer: Buffer.from(await archive.arrayBuffer()) });
	await expect(page.getByRole('dialog')).toHaveCount(0);
}

test('shape drafts stay scoped to the composition when layer identities are reused', async ({ page }) => {
	await openSharedLayerArchive(page);
	await menu(page, 'Layer', 'Shapes and Text Animation');
	const shapes = page.getByRole('dialog', { name: 'Shapes and Text Animation', exact: true });
	const width = shapes.getByLabel('Shape width', { exact: true });
	const type = shapes.getByRole('combobox', { name: 'Shape type', exact: true });
	await width.fill('33');
	await type.selectOption('ellipse');
	const select = shapes.getByRole('combobox', { name: 'Composition', exact: true });
	await select.selectOption({ label: 'Second' });
	await expect(width).toHaveValue('100');
	await expect(type).toHaveValue('rectangle');
	await shapes.getByRole('button', { name: 'Add Shape', exact: true }).click();
	await expect(shapes.getByRole('option', { name: 'Shape 2', exact: true })).toBeAttached();
	await select.selectOption({ label: 'First' });
	await expect(shapes.getByRole('option', { name: 'Shape 2', exact: true })).toHaveCount(0);
});

test('switching compositions during a timeline drag cannot move the same local layer ID in the other composition', async ({ page }) => {
	await openSharedLayerArchive(page);
	await menu(page, 'View', 'Timeline');
	const timeline = page.getByRole('dialog', { name: 'Timeline', exact: true });
	const select = timeline.getByRole('combobox', { name: 'Composition', exact: true });
	const bar = timeline.getByRole('button', { name: 'Shape timing', exact: true });
	await bar.scrollIntoViewIfNeeded();
	const bounds = await bar.boundingBox();
	if (!bounds) throw new Error('The timing bar was unavailable.');
	const x = bounds.x + bounds.width / 4, y = bounds.y + bounds.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	try {
		await page.mouse.move(x + bounds.width * 0.4, y, { steps: 4 });
		await select.focus();
		await select.press('ArrowDown');
		await expect(select).toHaveValue('second');
	} finally { await page.mouse.up(); }
	const shape = timeline.getByRole('checkbox', { name: 'Shape', exact: true });
	const inFrame = timeline.getByLabel('In frame', { exact: true });
	await shape.check();
	await expect(inFrame).toHaveValue('0');
	await select.selectOption('first');
	await shape.check();
	await expect(inFrame).toHaveValue('0');
	await expect(timeline.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
});

test('Escape cancels a held timeline drag before it closes the Timeline', async ({ page }) => {
	await openSharedLayerArchive(page);
	await menu(page, 'View', 'Timeline');
	const timeline = page.getByRole('dialog', { name: 'Timeline', exact: true });
	const bar = timeline.getByRole('button', { name: 'Shape timing', exact: true });
	await bar.scrollIntoViewIfNeeded();
	const bounds = await bar.boundingBox();
	if (!bounds) throw new Error('The timing bar was unavailable.');
	const x = bounds.x + bounds.width / 4, y = bounds.y + bounds.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	try {
		await page.mouse.move(x + bounds.width * 0.4, y, { steps: 4 });
		await bar.focus();
		await page.keyboard.press('Escape');
		await expect(timeline).toBeVisible();
	} finally { await page.mouse.up(); }
	await timeline.getByRole('checkbox', { name: 'Shape', exact: true }).check();
	await expect(timeline.getByLabel('In frame', { exact: true })).toHaveValue('0');
	await expect(timeline.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
	await page.keyboard.press('Escape');
	await expect(timeline).toHaveCount(0);
});

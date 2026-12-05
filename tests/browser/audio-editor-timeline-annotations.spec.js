/* SPDX-License-Identifier: AGPL-3.0-only */

import { readFile } from 'node:fs/promises';

import {
	expect,
	test,
	toneA,
} from './audio-editor-test-fixtures.js';
import {
	assertNoSeriousAxeViolations,
	bootEditor,
	chooseCommandAction,

	chooseFileAction,
	chooseNestedCommandAction,
	closeDialog,
	collectClientErrors,
	chooseExportProjectFileAction,
	disableNativeSavePicker,
	importFiles,
	openExportDialog,
	readDownloadBytes,
	registerAudioEditorHooks,
	waitForEditor,
} from './audio-editor-test-helpers.js';
import { chooseExportFormat } from './helpers/export-format-selection.js';

const SCAPE_MIME_TYPE = 'application/vnd.soundscaper.scape+zip';

test.describe('native timeline annotations', () => {
	registerAudioEditorHooks(test);

	test('imports a CUE sheet as markers or labels through the normal Import command', async ({ page }) => {
		const editor = await bootEditor(page, '/embed/en/');
		const cueFile = {
			name: 'album.cue',
			mimeType: 'application/x-cue',
			buffer: Buffer.from('TITLE "Album"\nTRACK 01 AUDIO\n TITLE "Intro"\n INDEX 01 00:00:00\nTRACK 02 AUDIO\n TITLE "Song"\n INDEX 01 00:01:00'),
		};

		let choosingFile = page.waitForEvent('filechooser');
		await chooseFileAction(page, editor, 'Import');
		await (await choosingFile).setFiles(cueFile);
		let dialog = page.getByRole('dialog', { name: 'Import', exact: true });
		await expect(dialog).toContainText('album.cue');
		await dialog.getByRole('button', { name: 'Markers', exact: true }).click();
		await expect(editor.locator('[data-status]')).toHaveText('Markers: 2');
		await chooseNestedCommandAction(page, editor, 'Window', ['Markers']);
		await expect(editor.locator('[data-timeline-annotation-panel] [data-timeline-annotation]')).toHaveCount(2);
		await editor.getByRole('button', { name: 'Undo', exact: true }).click();

		choosingFile = page.waitForEvent('filechooser');
		await chooseFileAction(page, editor, 'Import');
		await (await choosingFile).setFiles(cueFile);
		dialog = page.getByRole('dialog', { name: 'Import', exact: true });
		await dialog.getByRole('button', { name: 'Labels', exact: true }).click();
		await expect(editor.locator('[data-status]')).toHaveText('Imported 2 label(s).');
		await expect(editor.locator('[data-label-track] [data-label-id]')).toHaveCount(2);
	});

	test('round-trips authored markers and regions through rendered WAV cue metadata', async ({
		browserName,
		page,
	}) => {
		test.skip(browserName !== 'chromium', 'The nightly browser coverage surface is Chromium.');
		test.setTimeout(90_000);
		await disableNativeSavePicker(page);
		const errors = collectClientErrors(page);
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [toneA]);
		await chooseNestedCommandAction(page, editor, 'Window', ['Markers']);
		const panel = editor.getByRole('region', { name: 'Markers', exact: true });
		await panel.getByRole('button', { name: '+ New Marker', exact: true }).click();

		let rows = panel.locator('li');
		await expect(rows).toHaveCount(1);
		const marker = rows.nth(0).getByRole('button', { name: /Marker/u });
		await marker.press('Enter');
		const markerEditor = rows.nth(0).getByRole('group', { name: 'Edit marker', exact: true });
		await markerEditor.getByRole('textbox', { name: 'Name', exact: true }).fill('Slate');
		await markerEditor.getByRole('textbox', { name: 'Name', exact: true }).press('Tab');
		await expect(markerEditor.getByRole('combobox', { name: 'Color', exact: true })).toBeFocused();
		await markerEditor.getByRole('combobox', { name: 'Color', exact: true }).selectOption('blue');
		await markerEditor.getByRole('combobox', { name: 'Anchor', exact: true }).selectOption('musical');

		const ruler = editor.locator('[data-ruler]');
		const rulerBounds = await ruler.boundingBox();
		expect(rulerBounds).not.toBeNull();
		await page.mouse.move(rulerBounds.x + 40, rulerBounds.y + 26);
		await page.mouse.down();
		await page.mouse.move(rulerBounds.x + 150, rulerBounds.y + 26, { steps: 5 });
		await page.mouse.up();
		await expect(panel.getByRole('button', { name: '+ New Marker', exact: true })).toBeEnabled();
		await panel.getByRole('button', { name: '+ New Marker', exact: true }).click();

		rows = panel.locator('li');
		await expect(rows).toHaveCount(2);
		const region = rows.nth(1).getByRole('button', { name: /Region/u });
		await expect(region).toBeFocused();
		await page.keyboard.press('Shift+Tab');
		await expect(marker).toBeFocused();
		await page.keyboard.press('Tab');
		await expect(region).toBeFocused();
		await page.keyboard.press('Enter');
		const regionEditor = rows.nth(1).getByRole('group', { name: 'Edit marker', exact: true });
		await regionEditor.getByRole('textbox', { name: 'Name', exact: true }).fill('Verse');
		await regionEditor.getByRole('textbox', { name: 'Name', exact: true }).press('Tab');
		for (const field of ['Color', 'Kind', 'Anchor']) {
			await expect(regionEditor.getByRole('combobox', { name: field, exact: true })).toBeFocused();
			await page.keyboard.press('Tab');
		}
		await expect(regionEditor.getByRole('group', { name: 'Start sample', exact: true })).toBeFocused();
		await page.keyboard.press('Tab');
		await expect(regionEditor.getByRole('group', { name: 'End sample', exact: true })).toBeFocused();

		const exportDialog = await openExportDialog(page, editor);
		await chooseExportFormat(page, exportDialog, 'WAV');
		await exportDialog.getByRole('button', { name: 'Export', exact: true }).click();
		const download = exportDialog.locator('[data-export-download]');
		await expect(download).toBeVisible({ timeout: 20_000 });
		const rendered = Buffer.from(await readDownloadBytes(page, download));
		expect(rendered.indexOf(Buffer.from('cue '))).toBeGreaterThan(12);
		expect(rendered.indexOf(Buffer.from('adtl'))).toBeGreaterThan(12);
		await closeDialog(exportDialog);

		const originProjectId = await editor.getAttribute('data-project-id');
		await editor.getByRole('button', { name: 'New project', exact: true }).click();
		await expect.poll(() => editor.getAttribute('data-project-id')).not.toBe(originProjectId);
		await importFiles(editor, [{ name: 'annotated.wav', mimeType: 'audio/wav', buffer: rendered }], {
			timeout: 30_000,
		});
		await expect(editor).toHaveAttribute('data-clip-count', '1', { timeout: 30_000 });
		const imported = editor.getByRole('region', { name: 'Markers', exact: true });
		await expect(imported).toBeVisible();
		await expect(imported.locator('[data-timeline-annotation]')).toHaveCount(2, { timeout: 30_000 });
		await expect(imported.getByRole('button', { name: /^Slate.*Marker/u })).toBeVisible();
		await expect(imported.getByRole('button', { name: /^Verse.*Region/u })).toBeVisible();
		expect(errors).toEqual([]);
	});

	test('removes the marker lane and its layout offset when markers are hidden', async ({ page }) => {
		const editor = await bootEditor(page, '/embed/en/');
		const timeline = editor.locator('.audio-editor-timeline-panel');
		const rulerRow = timeline.locator('.audio-editor-ruler-row');

		await expect(timeline).toHaveAttribute('data-has-annotations', 'true');
		await expect(timeline).toHaveAttribute('data-show-markers', 'false');
		await expect(timeline.locator('[data-timeline-annotation-layer]')).toHaveCount(0);
		await expect(rulerRow).toHaveCSS('height', '34px');

		await chooseCommandAction(page, editor, 'View', 'Markers');
		await expect(timeline).toHaveAttribute('data-show-markers', 'true');
		await expect(timeline.locator('[data-timeline-annotation-layer]')).toBeVisible();
		await expect(rulerRow).toHaveCSS('height', '67px');

		await chooseCommandAction(page, editor, 'View', 'Markers');
		await expect(timeline).toHaveAttribute('data-show-markers', 'false');
		await expect(timeline.locator('[data-timeline-annotation-layer]')).toHaveCount(0);
		await expect(rulerRow).toHaveCSS('height', '34px');
	});

	test('authors with pointer and keyboard, announces state, survives forced colors, and reopens', async ({ page, browserName }) => {
		test.setTimeout(60_000);
		await page.setViewportSize({ width: 1440, height: 1100 });
		const errors = collectClientErrors(page);
		let editor = await bootEditor(page, '/embed/en/');
		await expect(editor).toHaveAttribute('data-product', 'soundscaper');
		await expect(editor.locator('.audio-editor-timeline-panel')).toHaveAttribute('data-has-annotations', 'true');
		await expect(editor.getByRole('region', { name: 'Markers' })).toHaveCount(0);
		await chooseNestedCommandAction(page, editor, 'Window', ['Markers']);
		await expect(editor.locator('[data-workspace-panel="markers"]')).toBeVisible();
		const panel = editor.getByRole('region', { name: 'Markers', exact: true });
		await expect(panel).toBeVisible();
		await expect(panel.getByText('No markers yet.', { exact: true })).toBeVisible();
		await expect(panel.getByRole('button')).toHaveCount(1);
		// The ruler lane stays absent until Show markers is enabled, from either
		// the Add Track flyout or the View menu.
		const laneActions = editor.locator('[data-timeline-annotation-create-actions]');
		await expect(laneActions).toHaveCount(0);
		await editor.getByRole('button', { name: 'Add track', exact: true }).click();
		const markerToggle = editor.locator('[data-show-markers-toggle]');
		await expect(markerToggle).toHaveAttribute('aria-checked', 'false');
		await markerToggle.click();
		await expect(laneActions).toBeVisible();

		await importFiles(editor, [toneA]);
		const addMarker = laneActions.getByRole('button', { name: '+ Marker', exact: true });
		await expect(laneActions.getByRole('button')).toHaveCount(1);
		await addMarker.click();
		let layer = editor.getByRole('listbox', { name: 'Markers and named regions', exact: true });
		await expect(layer).toBeVisible();
		await expect(layer).toHaveAttribute('aria-multiselectable', 'true');
		let options = layer.getByRole('option');
		await expect(options).toHaveCount(1);
		const marker = options.first();
		await expect(marker).toHaveAttribute('aria-label', /Unnamed annotation, Marker, \d+\.\d{3} s/u);
		await expect(marker).toHaveAttribute('aria-selected', 'true');
		await expect(marker).toHaveAttribute('aria-posinset', '1');
		await expect(marker).toHaveAttribute('aria-setsize', '1');
		await expect(marker).toBeFocused();

		// The docked panel announces its own creations; the ruler lane keeps the
		// announcement region that its keyboard shortcuts feed.
		const panelCreationStatus = editor.locator('[data-timeline-annotation-panel-create-status]');
		const creationStatus = editor.locator('[data-timeline-annotation-create-status]');
		for (const status of [panelCreationStatus, creationStatus]) {
			await expect(status).toHaveAttribute('role', 'status');
			await expect(status).toHaveAttribute('aria-live', 'polite');
			await expect(status).toHaveAttribute('aria-atomic', 'true');
		}
		await expect(creationStatus).toHaveText(/Created Marker: Unnamed annotation, \d+\.\d{3} s/u);

		await marker.focus();
		await marker.press('Shift+F10');
		const pointMenu = page.getByRole('menu').filter({ has: page.getByRole('menuitem', { name: 'Edit marker', exact: true }) });
		await expect(pointMenu.getByRole('menuitem')).toHaveCount(2);
		await expect(pointMenu.getByRole('menuitem', { name: 'Delete marker', exact: true })).toBeVisible();
		await pointMenu.getByRole('menuitem', { name: 'Edit marker', exact: true }).click();
		const rename = editor.locator('.audio-editor-timeline-annotation__rename--overlay');
		await expect(rename).toBeFocused();
		await rename.fill('Pointer cue');
		await rename.press('Enter');
		await expect(marker).toHaveAttribute('aria-label', /Pointer cue, Marker/u);
		await expect(marker).toBeFocused();
		await expect(marker.getByText('Pointer cue', { exact: true })).toBeVisible();

		const ruler = editor.locator('[data-ruler-focus]').first();
		await ruler.scrollIntoViewIfNeeded();
		const rulerBounds = await ruler.boundingBox();
		expect(rulerBounds).not.toBeNull();
		await page.mouse.click(rulerBounds.x + 360, rulerBounds.y + 50);
		await expect(editor.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
		await page.mouse.move(rulerBounds.x + 35, rulerBounds.y + 24);
		await page.mouse.down();
		await page.mouse.move(rulerBounds.x + 145, rulerBounds.y + 24, { steps: 5 });
		await page.mouse.up();
		await addMarker.click();
		options = layer.getByRole('option');
		await expect(options).toHaveCount(2);
		const region = options.nth(1);
		await expect(region).toBeFocused();
		await expect(region).toHaveAttribute('aria-label', /Unnamed annotation, Region, \d+\.\d{3}–\d+\.\d{3} s/u);
		await expect(region).toHaveAttribute('aria-selected', 'true');
		await expect(region).toHaveAttribute('aria-posinset', '2');
		await expect(region).toHaveAttribute('aria-setsize', '2');
		await expect(creationStatus).toHaveText(/Created Region: Unnamed annotation, \d+\.\d{3}–\d+\.\d{3} s/u);

		const regionLabelBeforeMove = await region.getAttribute('aria-label');
		await region.press('Control+ArrowRight');
		await expect(region).toHaveAttribute('aria-label', regionLabelBeforeMove.replace(
			/(\d+\.\d{3})–(\d+\.\d{3}) s$/u,
			(_, start, end) => `${(Number(start) + 1).toFixed(3)}–${(Number(end) + 1).toFixed(3)} s`,
		));
		const regionLabelBeforeResize = await region.getAttribute('aria-label');
		const endHandle = region.locator('[data-annotation-edge="end"]');
		const endHandleBounds = await endHandle.boundingBox();
		expect(endHandleBounds).not.toBeNull();
		await page.mouse.move(
			endHandleBounds.x + endHandleBounds.width / 2,
			endHandleBounds.y + endHandleBounds.height / 2,
		);
		await page.mouse.down();
		await page.mouse.move(
			endHandleBounds.x + endHandleBounds.width / 2 + 32,
			endHandleBounds.y + endHandleBounds.height / 2,
			{ steps: 4 },
		);
		await page.mouse.up();
		await expect.poll(() => region.getAttribute('aria-label')).not.toBe(regionLabelBeforeResize);

		await marker.click({ modifiers: ['Shift'] });
		await expect(marker).toHaveAttribute('aria-selected', 'true');
		await expect(region).toHaveAttribute('aria-selected', 'true');
		await marker.press('Control+g');
		await region.click();
		await expect(marker).toHaveAttribute('aria-selected', 'true');
		const groupedPoint = await marker.getAttribute('aria-label');
		await region.press('Control+ArrowRight');
		await expect(marker).not.toHaveAttribute('aria-label', groupedPoint);
		await region.press('Control+Shift+g');
		await region.click();
		await expect(marker).toHaveAttribute('aria-selected', 'false');

		await marker.click();
		await region.click({ button: 'right' });
		await expect(marker).toHaveAttribute('aria-selected', 'true');
		const rangeMenu = page.getByRole('menu').filter({ has: page.getByRole('menuitem', { name: 'Edit marker', exact: true }) });
		await expect(rangeMenu.getByRole('menuitem')).toHaveCount(4);
		await rangeMenu.getByRole('menuitem', { name: /^Labeled audio/u }).hover();
		await expect(page.getByRole('menuitem', { name: 'Copy', exact: true })).toBeVisible();
		await rangeMenu.getByRole('menuitem', { name: 'Export range', exact: true }).click();
		const rangeExport = page.getByRole('dialog', { name: 'Export audio', exact: true });
		await expect(rangeExport.getByRole('button', { name: 'Output: Current selection', exact: true })).toBeVisible();
		await closeDialog(rangeExport);
		// The View command removes and restores both the controls and their lane.
		await chooseCommandAction(page, editor, 'View', 'Markers');
		await expect(laneActions).toHaveCount(0);
		await expect(editor.locator('[data-timeline-annotation-layer]')).toHaveCount(0);
		await chooseCommandAction(page, editor, 'View', 'Markers');
		await expect(laneActions).toBeVisible();

		await expect(editor.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
		await assertNoSeriousAxeViolations(page, '[data-timeline-annotation-panel]');
		await assertNoSeriousAxeViolations(page, '[data-timeline-annotation-layer]');

		if (browserName === 'chromium') {
			await page.emulateMedia({ forcedColors: 'active' });
			const banner = region.getByText('Unnamed annotation', { exact: true });
			await expect(banner).toHaveCSS('color', 'rgb(0, 0, 0)');
			await page.emulateMedia({ forcedColors: 'none' });
		}

		await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved', { timeout: 15_000 });
		const projectId = await editor.getAttribute('data-project-id');
		expect(projectId).toBeTruthy();
		await page.reload();
		editor = await waitForEditor(page);
		await expect(editor).toHaveAttribute('data-project-id', projectId);
		await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
		layer = editor.getByRole('listbox', { name: 'Markers and named regions', exact: true });
		await expect(layer.getByRole('option')).toHaveCount(2);
		await expect(layer.getByRole('option', { name: /Pointer cue, Marker/u })).toBeVisible();
		await expect(layer.getByRole('option', { name: /Unnamed annotation, Region/u })).toBeVisible();
		await layer.getByRole('option', { name: /Pointer cue, Marker/u }).click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Delete marker', exact: true }).click();
		await expect(layer.getByRole('option')).toHaveCount(1);
		expect(errors).toEqual([]);
	});

	test('opens Soundscaper V29 as opaque read-only in Framescaper and preserves annotations at home', async ({ createBrowserContext, page }) => {
		test.setTimeout(90_000);
		const originErrors = collectClientErrors(page);
		const origin = await bootEditor(page, '/embed/en/');
		await importFiles(origin, [toneA]);
		await chooseNestedCommandAction(page, origin, 'Window', ['Markers']);
		const originPanel = origin.getByRole('region', { name: 'Markers', exact: true });
		await originPanel.getByRole('button', { name: '+ New Marker', exact: true }).click();
		const originMarker = originPanel.locator('[data-timeline-annotation]');
		await expect(originMarker).toHaveCount(1);
		await originMarker.focus();
		await originMarker.press('Enter');
		const rename = originPanel.getByRole('group', { name: 'Edit marker', exact: true })
			.getByRole('textbox', { name: 'Name', exact: true });
		await rename.fill('Cross-product cue');
		await rename.press('Enter');
		await expect(origin.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved', { timeout: 15_000 });
		const projectId = await origin.getAttribute('data-project-id');
		const outbound = await captureScapeArchive(page, origin);
		const baseURL = new URL(page.url()).origin;
		// The archive carries this handoff; release each editor before booting
		// the next product so coverage runs keep one editor runtime alive.
		await page.context().close();
		const openedContexts = [];
		try {
			const framesContext = await createBrowserContext({ baseURL, serviceWorkers: 'block' });
			openedContexts.push(framesContext);
			const framesPage = framesContext.pages()[0] ?? await framesContext.newPage();
			const frameErrors = collectClientErrors(framesPage);
			const framescaper = await bootEditor(framesPage, '/framescaper/embed/en/');
			await openScapeArchive(framescaper, outbound, 'timeline-annotations.sscape');
			await expect(framesPage.locator('[data-editor-toast="workspace-status-error"]'))
				.toContainText('This project is read-only.', { timeout: 20_000 });
			await expect(framescaper).toHaveAttribute('data-product', 'framescaper');
			await expect(framescaper).toHaveAttribute('data-project-id', /^opaque-project-/u);
			await expect(framescaper).toHaveAttribute('data-edit-block-reason', 'read-only');
			await expect(framescaper.getByRole('region', { name: 'Markers' })).toHaveCount(0);
			await expect(framescaper.getByRole('listbox', { name: 'Markers and named regions' })).toHaveCount(0);
			await expect(framesPage.getByRole('dialog', { name: 'Project features unavailable' }))
				.toHaveCount(0);
			expect(frameErrors).toEqual([]);
			await framesContext.close();
			const homeContext = await createBrowserContext({ baseURL, serviceWorkers: 'block' });
			openedContexts.push(homeContext);
			const homePage = homeContext.pages()[0] ?? await homeContext.newPage();
			const homeErrors = collectClientErrors(homePage);
			const home = await bootEditor(homePage, '/embed/en/');
			await openScapeArchive(home, outbound, 'timeline-annotations-return.sscape');
			await expect(home).toHaveAttribute('data-project-id', projectId, { timeout: 20_000 });
			await expect(home).not.toHaveAttribute('data-edit-block-reason', /.+/u);
			await expect(home.locator('[data-project-feature-compatibility]')).toHaveCount(0);
			await chooseNestedCommandAction(homePage, home, 'Window', ['Markers']);
			const returnedPanel = home.getByRole('region', { name: 'Markers', exact: true });
			await expect(returnedPanel.locator('[data-timeline-annotation]')).toHaveCount(1);
			await expect(returnedPanel.getByRole('button', { name: /^Cross-product cue.*Marker/u })).toBeVisible();
			expect(homeErrors).toEqual([]);
		} finally {
			for (const openedContext of openedContexts.reverse()) {
				await openedContext.close();
			}
		}
		expect(originErrors).toEqual([]);
	});

	test('keeps ruler-corner actions outside both right-edge resize hit targets', async ({ page }) => {
		const [timelineCss, annotationCss] = await Promise.all([
			readFile(new URL('../../src/common/editor/ui/audio-editor-design-system/07-timeline-tracks.css', import.meta.url), 'utf8'),
			readFile(new URL('../../src/common/editor/ui/audio-editor-design-system/19-timeline-annotations.css', import.meta.url), 'utf8'),
		]);
		await page.setContent(`
			<style>${timelineCss}\n${annotationCss}</style>
			<div id="kw-audio-editor-design-system">
				<section class="audio-editor-timeline-panel" data-has-annotations="true" data-show-markers="true" style="width:660px">
					<div class="audio-editor-ruler-row" style="width:660px">
						<div class="audio-editor-ruler-corner" style="width:160px">
							<span>Tracks</span><button class="button">Add track</button>
							<div class="audio-editor-timeline-annotation-lane-actions" data-actions>
								<button>+ Marker</button>
							</div>
						</div>
						<div class="audio-editor-ruler-viewport" data-viewport style="width:500px">
							<canvas class="timeline-ruler" data-live-ruler style="width:500px;height:33px"></canvas>
							<div class="audio-editor-timeline-annotations" style="width:500px">
								<div class="audio-editor-timeline-annotation audio-editor-timeline-annotation--region"
									style="left:435px;width:60px">
									<span class="audio-editor-timeline-annotation__handle" data-annotation-edge="start"></span>
									<span class="audio-editor-timeline-annotation__handle" data-annotation-edge="end"></span>
								</div>
							</div>
						</div>
					</div>
				</section>
			</div>
		`);
		const actions = await page.locator('[data-actions]').boundingBox();
		const viewport = await page.locator('[data-viewport]').boundingBox();
		const ruler = await page.locator('[data-live-ruler]').boundingBox();
		const lane = await page.locator('.audio-editor-timeline-annotations').boundingBox();
		expect(actions).not.toBeNull();
		expect(viewport).not.toBeNull();
		expect(ruler).not.toBeNull();
		expect(lane).not.toBeNull();
		expect(actions.x + actions.width).toBeLessThanOrEqual(viewport.x);
		expect(ruler.height).toBe(33);
		expect(ruler.y + ruler.height).toBeLessThanOrEqual(lane.y);
		for (const edge of ['start', 'end']) {
			const handle = await page.locator(`[data-annotation-edge="${edge}"]`).boundingBox();
			expect(handle).not.toBeNull();
			const hit = await page.evaluate(({ x, y }) => (
				document.elementFromPoint(x, y)?.getAttribute('data-annotation-edge')
			), { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 });
			expect(hit).toBe(edge);
		}
	});
});

async function captureScapeArchive(page, editor) {
	await page.evaluate(() => Object.defineProperty(globalThis, 'showSaveFilePicker', {
		configurable: true,
		value: undefined,
	}));
	const downloading = page.waitForEvent('download');
	await chooseExportProjectFileAction(page, editor);
	const download = await downloading;
	const path = await download.path();
	expect(path).toBeTruthy();
	const archive = await readFile(path);
	await download.delete();
	return archive;
}

async function openScapeArchive(editor, archive, name) {
	await editor.locator('[data-aup4-input]').setInputFiles({
		name,
		mimeType: SCAPE_MIME_TYPE,
		buffer: archive,
	});
}

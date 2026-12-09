import AxeBuilder from '@axe-core/playwright';
import { expect } from '@playwright/test';
import { test } from '../audio-editor-test-fixtures.js';

import { handbookPlan } from '../../../scripts/lib/product-web-routing.mjs';

// The handbook is served from a path on the product origin, so every route in
// this suite carries the base the deployment serves it under - in the URLs it
// navigates to and in the URLs it expects a followed link to land on. A link
// authored root-absolute in Markdown is rebased at build time, and asserting
// the base is how a link that missed that rebase is caught here rather than in
// production, where it would land on the editor instead of a handbook page.
const BASE = handbookPlan('soundscaper').scope;

test('publishes only Soundscaper tutorials on the Soundscaper origin', async ({ page }) => {
	await page.goto(BASE);
	await expect(page.getByRole('heading', { level: 1, name: 'Soundscaper Handbook' })).toBeVisible();
	await expect(page.getByRole('link', { name: /Framescaper/u })).toHaveCount(0);
	const foreignTutorial = await page.request.get(`${BASE}framescaper/first-project/`);
	expect(foreignTutorial.status()).toBe(404);
	const sharedChooser = await page.request.get(`${BASE}start/choose-an-editor/`);
	expect(sharedChooser.status()).toBe(404);
	await page.goto(`${BASE}soundscaper/edit-mix-and-export/`);
	await expect(page.locator('a[href*="framescaper.org/docs"]')).toHaveCount(0);
	await page.goto(BASE);
	await page.getByRole('link', { name: 'Start the first tutorial' }).click();
	await expect(page).toHaveURL(new RegExp(`${BASE}tutorials/your-first-project/$`, 'u'));
});

test('starts a newcomer on a tutorial and hands them on to the how-to guides', async ({ page }) => {
	await page.goto(`${BASE}tutorials/`);
	await expect(page.getByRole('heading', { level: 1, name: 'Tutorials' })).toBeVisible();
	await page.getByRole('link', { name: 'Your first Soundscaper project' }).first().click();
	await expect(page).toHaveURL(new RegExp(`${BASE}tutorials/your-first-project/$`, 'u'));
	// The example the tutorial is a lesson on is handed to the reader, not
	// merely named, and it comes from the assets bucket rather than the site.
	await expect(page.getByRole('link', { name: 'guide-music-loop.wav' })).toHaveAttribute('href', /^https:\/\/assets\.soundscaper\.org\/guides\/examples\/guide-music-loop\.wav$/u);
	await page.getByRole('link', { name: 'Fade in and fade out' }).first().click();
	await expect(page).toHaveURL(new RegExp(`${BASE}guides/volume/fade-in-and-fade-out/$`, 'u'));
});

test('opens the browser editor in the language of the handbook', async ({ page }) => {
	await page.goto(BASE);
	await expect(page.getByRole('link', { name: 'Open Soundscaper', exact: true })).toHaveAttribute('href', 'https://soundscaper.org/en/');
	await page.goto(`${BASE}pt-br/`);
	await expect(page.getByRole('link', { name: 'Open Soundscaper', exact: true })).toHaveAttribute('href', 'https://soundscaper.org/pt-BR/');
	await page.goto(`${BASE}pt-br/soundscaper/`);
	await expect(page.getByRole('link', { name: 'soundscaper.org/pt-BR', exact: true })).toHaveAttribute('href', 'https://soundscaper.org/pt-BR/');
	await page.goto(`${BASE}pt-br/tutorials/your-first-project/`);
	await expect(page.getByRole('link', { name: 'Abra o Soundscaper', exact: true })).toHaveAttribute('href', 'https://soundscaper.org/pt-BR/');
	await page.goto(`${BASE}fr/guides/analysis/find-clipping/`);
	await expect(page.getByRole('link', { name: 'Ouvrez Soundscaper', exact: true })).toHaveAttribute('href', 'https://soundscaper.org/fr/');
	await page.goto(`${BASE}de/guides/editing/undo-and-redo/`);
	await expect(page.getByRole('link', { name: 'Öffnen Sie Soundscaper', exact: true })).toHaveAttribute('href', 'https://soundscaper.org/de/');
});

test('reaches a guide through its category, and back out again', async ({ page }) => {
	await page.goto(`${BASE}guides/`);
	await expect(page.getByRole('heading', { level: 1, name: 'How-to guides' })).toBeVisible();

	// The index groups the guides by category, and each category heading is a
	// link to the category's own page rather than a bare label.
	await page.getByRole('heading', { level: 2, name: 'Volume and dynamics' }).getByRole('link').click();
	await expect(page).toHaveURL(new RegExp(`${BASE}guides/volume/$`, 'u'));
	await expect(page.getByRole('heading', { level: 1, name: 'Volume and dynamics' })).toBeVisible();

	await page.getByRole('link', { name: 'Normalize peaks to a set level' }).first().click();
	await expect(page).toHaveURL(new RegExp(`${BASE}guides/volume/normalize-peaks/$`, 'u'));
	await expect(page.getByRole('heading', { level: 1, name: 'Normalize peaks to a set level' })).toBeVisible();

	// Every guide leads back to the rest of its category and on to a related one.
	await page.getByRole('link', { name: 'Even out volume with a compressor' }).first().click();
	await expect(page).toHaveURL(new RegExp(`${BASE}guides/volume/even-out-volume-with-a-compressor/$`, 'u'));
});

test('local search indexes generated runtime references without cross-origin requests', async ({ page, baseURL }) => {
	const firstPartyOrigin = new URL(baseURL).origin;
	const crossOriginRequests = [];
	page.on('request', (request) => {
		const url = new URL(request.url());
		if (/^https?:$/u.test(url.protocol) && url.origin !== firstPartyOrigin) crossOriginRequests.push(url.href);
	});
	await page.goto(BASE);
	await page.getByRole('button', { name: 'Search' }).click();
	await page.getByPlaceholder('Search').fill('WavPack');
	const dialog = page.getByRole('dialog', { name: 'Search' });
	await expect(dialog.getByText(/\d+ results? for WavPack/u)).toBeVisible();
	await dialog.getByRole('link', { name: 'Export formats' }).click();
	await expect(page).toHaveURL(new RegExp(`${BASE}reference/generated/formats/$`, 'u'));
	await expect(page.getByRole('cell', { name: 'WavPack', exact: true })).toBeVisible();
	expect(crossOriginRequests).toEqual([]);
});

test('readers open the handbook drawer on mobile and from the left of the desktop comparison header', async ({ page }) => {
	for (const { width, path } of [
		{ width: 1600, path: 'start/how-soundscaper-compares/' },
		{ width: 390, path: 'soundscaper/recording/' },
	]) {
		await page.setViewportSize({ width, height: 844 });
		await page.goto(`${BASE}${path}`);
		const menu = page.getByRole('button', { name: /menu/iu });
		const storage = page.getByRole('navigation', { name: 'Main', exact: true })
			.getByRole('link', { name: 'Storage, backups, and privacy', exact: true });
		const title = page.getByRole('heading', { level: 1, includeHidden: true });
		const titleBox = await title.boundingBox();
		await expect(menu).toBeVisible();
		await expect(storage).toBeHidden();
		if (width === 1600) {
			const menuBox = await menu.boundingBox();
			const siteTitle = page.getByRole('banner').getByRole('link', { name: 'Soundscaper Handbook', exact: true });
			expect(menuBox.x + menuBox.width).toBeLessThan((await siteTitle.boundingBox()).x);
		}
		await menu.focus();
		await page.keyboard.press('Enter');
		await expect(storage).toBeVisible();
		expect((await title.boundingBox()).x).toBeCloseTo(titleBox.x, 0);
		expect((await title.boundingBox()).width).toBeCloseTo(titleBox.width, 0);
		await page.keyboard.press('Escape');
		await expect(storage).toBeHidden();
		await expect(menu).toBeFocused();
		await menu.click();
		await expect(storage).toBeVisible();
		await menu.click();
		await expect(storage).toBeHidden();
		await menu.click();
		await storage.click();
		await expect(page).toHaveURL(new RegExp(`${BASE}projects-and-data/storage-backups-and-privacy/$`, 'u'));
		if (width === 1600) {
			await expect(storage).toBeVisible();
			await expect(menu).toBeHidden();
		} else {
			await expect(storage).toBeHidden();
		}
	}
});

test('resizing an open mobile drawer keeps desktop navigation and the article available', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto(`${BASE}soundscaper/recording/`);
	const menu = page.getByRole('button', { name: /menu/iu });
	const storage = page.getByRole('navigation', { name: 'Main', exact: true })
		.getByRole('link', { name: 'Storage, backups, and privacy', exact: true });
	const articleIsInert = () => page.getByRole('main', { includeHidden: true })
		.evaluate((element) => Boolean(element.closest('[inert]')));
	await menu.click();
	await expect(storage).toBeVisible();
	await expect.poll(articleIsInert).toBe(true);
	await page.setViewportSize({ width: 1600, height: 844 });
	await expect(menu).toBeHidden();
	await expect(storage).toBeVisible();
	await expect.poll(articleIsInert).toBe(false);
	await page.setViewportSize({ width: 390, height: 844 });
	await expect(menu).toBeVisible();
	await expect(storage).toBeHidden();
	await expect.poll(articleIsInert).toBe(false);
});

test('the docked handbook sidebar and the drawers remain usable without JavaScript', async ({ browser }) => {
	const context = await browser.newContext({ javaScriptEnabled: false });
	try {
		const page = await context.newPage();
		const menu = page.getByRole('button', { name: /menu/iu });
		const storage = page.getByRole('navigation', { name: 'Main', exact: true })
			.getByRole('link', { name: 'Storage, backups, and privacy', exact: true });
		await page.setViewportSize({ width: 1600, height: 844 });
		for (const path of ['', 'soundscaper/recording/', 'start/comparisons/soundscaper-vs-audacity/']) {
			await page.goto(`${BASE}${path}`);
			await expect(menu).toBeHidden();
			await expect(storage).toBeVisible();
			const storageBox = await storage.boundingBox();
			expect(storageBox.x + storageBox.width).toBeLessThan((await page.getByRole('heading', { level: 1 }).boundingBox()).x);
		}
		await page.setViewportSize({ width: 390, height: 844 });
		await page.goto(BASE);
		await expect(menu).toBeHidden();
		await expect(storage).toBeHidden();
		for (const { width, path } of [
			{ width: 1600, path: 'start/how-soundscaper-compares/' },
			{ width: 390, path: 'soundscaper/recording/' },
		]) {
			await page.setViewportSize({ width, height: 844 });
			await page.goto(`${BASE}${path}`);
			await expect(storage).toBeHidden();
			await menu.click();
			await expect(storage).toBeVisible();
			await menu.click();
			await expect(storage).toBeHidden();
		}
	} finally {
		await context.close();
	}
});

test('states a local model purpose and keeps packaged-test mechanics collapsed', async ({ page }) => {
	await page.goto(`${BASE}reference/local-models/silero-vad-v6/`);
	await expect(page.getByRole('heading', { level: 2, name: 'Purpose and use case' })).toBeVisible();
	const disclosure = page.locator('details#what-the-packaged-test-checks');
	await expect(disclosure).not.toHaveAttribute('open', '');
	await expect(disclosure.getByText(/silero-voice-activity/u)).toBeHidden();
	await disclosure.locator('summary').click();
	await expect(disclosure.getByText(/silero-voice-activity/u)).toBeVisible();
});

test('gives the comparison page full width while standard pages keep their reading layout', async ({ page }) => {
	await page.setViewportSize({ width: 1600, height: 1000 });
	await page.goto(`${BASE}start/how-soundscaper-compares/`);
	const comparisonTitle = page.getByRole('heading', { level: 1, name: 'How Soundscaper compares' });
	await expect(comparisonTitle).toBeVisible();
	const comparisonWidth = (await comparisonTitle.boundingBox()).width;
	expect(comparisonWidth).toBeGreaterThan(900);
	const sidebarLink = page.getByRole('navigation', { name: 'Main', exact: true })
		.getByRole('link', { name: 'How Soundscaper compares', exact: true });
	const contents = page.getByRole('navigation', { name: 'On this page', exact: true });
	await expect(sidebarLink).toBeHidden();
	await expect(contents).toBeVisible();
	for (const width of [1600, 2400]) {
		await page.setViewportSize({ width, height: 1000 });
		const titleBox = await comparisonTitle.boundingBox();
		const contentsBox = await contents.boundingBox();
		expect(titleBox.x).toBeLessThanOrEqual(48);
		expect(contentsBox.x - (titleBox.x + titleBox.width)).toBeLessThanOrEqual(64);
		expect(contentsBox.width).toBeLessThanOrEqual(300);
		let referenceColumns;
		for (const table of await page.getByRole('table').all()) {
			const columns = await table.locator('tbody tr').first().locator('th, td').evaluateAll((cells) => cells.map((cell) => {
				const { x, width: columnWidth } = cell.getBoundingClientRect();
				return { x, width: columnWidth };
			}));
			referenceColumns ??= columns;
			expect(columns).toHaveLength(referenceColumns.length);
			for (const [index, column] of columns.entries()) {
				expect(column.x).toBeCloseTo(referenceColumns[index].x, 0);
				expect(column.width).toBeCloseTo(referenceColumns[index].width, 0);
			}
			expect((await table.boundingBox()).width).toBeGreaterThanOrEqual(titleBox.width - 1);
		}
	}

	await page.setViewportSize({ width: 1600, height: 1000 });
	await page.goto(`${BASE}soundscaper/recording/`);
	const standardTitle = page.getByRole('heading', { level: 1 });
	await expect(standardTitle).toBeVisible();
	expect((await standardTitle.boundingBox()).width).toBeLessThan(comparisonWidth - 180);
	await expect(page.getByRole('navigation', { name: 'On this page', exact: true })).toBeVisible();

	for (const width of [1280, 390]) {
		await page.setViewportSize({ width, height: 844 });
		await page.goto(`${BASE}start/how-soundscaper-compares/`);
		await expect(comparisonTitle).toBeVisible();
		await expect(page.getByRole('navigation', { name: /^On this page/u })).toBeVisible();
		const pageWidth = await page.evaluate(() => ({ content: document.documentElement.scrollWidth, viewport: window.innerWidth }));
		expect(pageWidth.content).toBeLessThanOrEqual(pageWidth.viewport);
		const comparisonScroll = page.getByRole('region', { name: 'Platform and terms', exact: true });
		const scrollBox = await comparisonScroll.boundingBox();
		const feature = comparisonScroll.getByRole('rowheader').first();
		await comparisonScroll.focus();
		await page.keyboard.press('ArrowRight');
		await expect.poll(() => comparisonScroll.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
		await expect(feature).toBeVisible();
		expect((await feature.boundingBox()).x).toBeCloseTo(scrollBox.x, 0);
		await comparisonScroll.evaluate((element) => { element.scrollLeft = element.scrollWidth; });
		const focusLabel = comparisonScroll.getByText('MIDI focus', { exact: true });
		const featureBox = await feature.boundingBox();
		expect((await focusLabel.boundingBox()).x).toBeGreaterThanOrEqual(featureBox.x + featureBox.width);
	}
});

test('keeps wrapped comparison text inside cells without vertical table scrolling', async ({ page }) => {
	await page.setViewportSize({ width: 1920, height: 1000 });
	await page.goto(`${BASE}start/how-soundscaper-compares/`);
	const overflow = await page.getByRole('table').evaluateAll((tables) => tables.flatMap((table) => {
		const problems = [];
		for (const container of [table, table.parentElement]) {
			if (container.scrollHeight > container.clientHeight + 1) problems.push({ section: table.parentElement.getAttribute('aria-label'), verticalScroll: true });
		}
		for (const body of table.tBodies) {
			for (const row of body.rows) {
				for (const cell of row.cells) {
					const bounds = cell.getBoundingClientRect();
					const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
					while (walker.nextNode()) {
						const node = walker.currentNode;
						if (!node.textContent.trim() || node.parentElement.closest('[popover]')) continue;
						const range = document.createRange();
						range.selectNodeContents(node);
						if ([...range.getClientRects()].some((rect) => rect.width > 0 && (rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1 || rect.right > bounds.right + 1))) {
							problems.push({ row: row.cells[0].textContent, text: node.textContent.trim() });
						}
					}
				}
			}
		}
		return problems;
	}));
	expect(overflow).toEqual([]);
});

test('uses compact product headers and condensed table text with regular tooltips', async ({ page }) => {
	await page.setViewportSize({ width: 1000, height: 1000 });
	await page.goto(`${BASE}start/how-soundscaper-compares/`);
	const section = page.getByRole('region', { name: 'Platform and terms', exact: true });
	const headers = section.getByRole('columnheader');
	const audacity = headers.filter({ hasText: /^Audacity/u });
	await expect(audacity).toHaveAccessibleName(/^Audacity\s+\d/u);
	await expect(audacity.locator('img')).toHaveAttribute('src', `${BASE}comparison-logos/audacity-4.png`);
	for (const product of [/^Audition\s+\d/u, /^Pro Tools Studio\s+\d/u, /^Ableton Live\s+\d/u, /^BandLab\b/u, /^Soundtrap\b/u]) {
		await expect(section.getByRole('columnheader', { name: product }).locator('img')).toBeAttached();
	}
	const logos = headers.locator('img');
	await expect(audacity.locator('img')).toBeVisible();
	await expect(headers.filter({ hasText: /^Cubase Pro/u }).locator('img')).toBeAttached();
	await expect.poll(() => logos.evaluateAll(images => images.every(image =>
		image.complete && image.naturalWidth > 0 && image.alt === '' && image.src.startsWith(location.origin)))).toBe(true);

	const label = section.getByRole('rowheader', { name: 'Open-source licence', exact: true });
	const font = await label.evaluate(element => getComputedStyle(element).fontFamily);
	expect(font).toContain('Roboto Condensed Variable');
	expect(await page.evaluate(async () => (await document.fonts.load('16px "Roboto Condensed Variable"')).length)).toBeGreaterThan(0);
	expect(await audacity.evaluate(element => parseFloat(getComputedStyle(element).fontSize)))
		.toBeLessThan(await label.evaluate(element => parseFloat(getComputedStyle(element).fontSize)));
	expect((await audacity.boundingBox()).width).toBeLessThanOrEqual(65);
	const logic = section.getByRole('columnheader', { name: /^Apple Logic Pro\s+\d/u });
	const logicLabel = logic.getByTitle(/^Apple Logic Pro\s+\d/u);
	await expect(logicLabel).toHaveCSS('text-overflow', 'ellipsis');
	expect(await logicLabel.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
	const logicLogo = await logic.locator('img').boundingBox();
	const logicHeader = await logic.boundingBox();
	expect(logicLogo.width).toBeGreaterThanOrEqual(28);
	expect(logicLogo.x + logicLogo.width).toBeLessThanOrEqual(logicHeader.x + logicHeader.width);
	const license = section.getByRole('row', { name: /^Open-source licence\s/u }).getByRole('cell').first();
	await expect(license.getByRole('button')).toHaveText('+');
	await expect(license.getByRole('button')).toHaveAccessibleDescription(/AGPL-3\.0-only/u);

	const detail = section.getByRole('tooltip', { includeHidden: true }).first();
	const pageFont = await page.getByRole('heading', { level: 1 }).evaluate(element => getComputedStyle(element).fontFamily);
	await expect(detail).toHaveCSS('font-family', pageFont);
});

test('comparison cell details open when JavaScript is unavailable', async ({ browser }) => {
	const context = await browser.newContext({ javaScriptEnabled: false });
	try {
		const page = await context.newPage();
		await page.goto(`${BASE}start/how-soundscaper-compares/`);
		const note = page.getByRole('table').getByRole('button').first();
		const detail = page.getByRole('tooltip', { includeHidden: true }).first();
		await note.click();
		await expect(detail).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(detail).toBeHidden();
	} finally {
		await context.close();
	}
});

test('scrolling a comparison column behind the pinned row heading closes its floating detail', async ({ page }) => {
	await page.setViewportSize({ width: 900, height: 844 });
	await page.goto(`${BASE}start/how-soundscaper-compares/`);
	const firstSection = page.getByRole('region', { name: 'Platform and terms', exact: true });
	const note = firstSection.getByRole('button').first();
	const detail = firstSection.getByRole('tooltip', { includeHidden: true }).first();
	await note.focus();
	await expect(detail).toBeVisible();
	await note.evaluate((button) => {
		const cell = button.closest('td');
		const heading = cell.parentElement.querySelector('th[scope="row"]');
		const section = cell.closest('[role="region"]');
		section.scrollLeft += cell.getBoundingClientRect().right - heading.getBoundingClientRect().right + 1;
	});
	await expect(detail).toBeHidden();
});

test('the comparison header leaves the final verdict summary unobstructed', async ({ page }) => {
	await page.setViewportSize({ width: 1600, height: 844 });
	await page.goto(`${BASE}start/how-soundscaper-compares/`);
	const summary = page.getByRole('heading', { name: 'Verdict totals', exact: true });
	const duplicateHeader = page.locator('.comparison-sticky-header');
	await page.getByRole('region', { name: 'File format support', exact: true }).scrollIntoViewIfNeeded();
	await expect(duplicateHeader).toBeVisible();
	await summary.evaluate((heading) => {
		heading.scrollIntoView({ block: 'start' });
		window.scrollBy(0, window.innerHeight / 2);
	});
	await expect(duplicateHeader).toBeHidden();
});

test('renders comparison verdicts as accessible symbols with distinct colours', async ({ page }) => {
	await page.goto(`${BASE}start/how-soundscaper-compares/`);
	await expect(page.getByRole('heading', { level: 1, name: 'How Soundscaper compares' })).toBeVisible();
	const tables = page.getByRole('table');
	expect(await tables.count()).toBeGreaterThan(0);
	const colours = [];
	for (const [symbol, label] of [['+', 'Supported'], ['~', 'Limited'], ['/', 'Unavailable']]) {
		const verdict = tables.getByRole('img', { name: label, exact: true }).first();
		await expect(verdict).toHaveText(symbol);
		await expect(verdict).toBeVisible();
		colours.push(await verdict.evaluate((element) => getComputedStyle(element).color));
	}
	expect(new Set(colours).size).toBe(3);
});

test('keeps comparison sources collapsed and reveals cell details on hover, focus, and tap', async ({ page, isMobile }) => {
	await page.goto(`${BASE}start/how-soundscaper-compares/`);
	const sources = page.getByText('Where these claims come from', { exact: true });
	const releaseNotes = page.getByRole('link', { name: 'release notes', exact: true });
	const formatSource = page.getByRole('link', { name: 'Audacity’s FFmpeg guide', exact: true });
	await expect(releaseNotes).toBeHidden();
	await expect(formatSource).toBeHidden();
	await sources.click();
	await expect(releaseNotes).toBeVisible();
	await expect(formatSource).toBeVisible();
	await sources.click();
	await expect(releaseNotes).toBeHidden();
	await expect(formatSource).toBeHidden();

	const windows = page.getByRole('region', { name: 'Platform and terms', exact: true })
		.getByRole('row', { name: /^Runs on Windows /u });
	const cell = windows.getByRole('cell').nth(1);
	const note = cell.getByRole('button');
	const detail = cell.getByRole('tooltip', { includeHidden: true });
	const explanation = await detail.textContent();
	await expect(detail).toBeHidden();
	await cell.hover({ position: { x: 4, y: 4 } });
	await expect(detail).toBeVisible();
	const corner = await cell.evaluate((element) => {
		const style = getComputedStyle(element, '::before');
		return { content: style.content, colour: style.borderTopColor, opacity: Number(style.opacity) };
	});
	const plainCorner = await windows.getByRole('cell').first().evaluate((element) => getComputedStyle(element, '::before').content);
	const verdictColour = await cell.getByRole('img', { name: 'Supported', exact: true })
		.evaluate((element) => getComputedStyle(element).color);
	expect(corner.content).toBe('""');
	expect(corner.colour).toBe(verdictColour);
	expect(corner.opacity).toBeGreaterThan(0);
	expect(corner.opacity).toBeLessThan(1);
	expect(plainCorner).toBe('none');
	await detail.hover();
	await expect(detail).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(detail).toBeHidden();
	await note.focus();
	await expect(detail).toBeVisible();
	await expect(note).toHaveAccessibleDescription(explanation);
	await page.keyboard.press('Escape');
	await expect(detail).toBeHidden();
	if (isMobile) await note.tap();
	else await note.click();
	await expect(detail).toBeVisible();

	// Audit the open tooltip and its trigger here; the route audit below covers
	// the complete comparison page without repeating its costly table scan.
	const detailId = await detail.getAttribute('id');
	expect(detailId).toBeTruthy();
	const accessibility = await new AxeBuilder({ page })
		.include(`[aria-describedby="${detailId}"]`)
		.include(`[role="tooltip"][id="${detailId}"]`)
		.analyze();
	expect(accessibility.violations.filter(({ impact }) => impact === 'serious' || impact === 'critical')).toEqual([]);
	await page.getByRole('heading', { level: 1 }).click();
	await expect(detail).toBeHidden();
	const macros = page.getByRole('region', { name: 'Effects and plug-ins', exact: true })
		.getByRole('row', { name: /^Macros and batch chains /u }).getByRole('cell').nth(5);
	await expect(macros.getByRole('button')).toHaveText('+');
	await macros.getByRole('button').focus();
	await expect(macros.getByRole('button')).toHaveAccessibleDescription('Custom actions / ReaScript / batch converter');
});

// The generated reference pages carry the widest and longest tables in the
// handbook, so one of each shape is checked: a short one and the effect
// inventory, whose parameter table is the largest the generator produces.
for (const route of [
	BASE,
	`${BASE}soundscaper/recording/`,
	`${BASE}reference/generated/formats/`,
	`${BASE}reference/generated/audio-effects/`,
	`${BASE}guides/`,
	`${BASE}guides/volume/normalize-peaks/`,
	`${BASE}tutorials/clean-up-a-voice-recording/`,
	`${BASE}start/how-soundscaper-compares/`,
]) {
	test(`has no serious accessibility violations at ${route}`, async ({ page }) => {
		test.slow(
			route === `${BASE}start/how-soundscaper-compares/`,
			'The expanded comparison matrix needs a longer complete accessibility scan on shared CI runners.',
		);
		await page.goto(route);
		const results = await new AxeBuilder({ page }).analyze();
		const serious = results.violations.filter(({ impact }) => impact === 'serious' || impact === 'critical');
		expect(serious).toEqual([]);
	});
}

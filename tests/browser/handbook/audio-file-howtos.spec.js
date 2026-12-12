/* SPDX-License-Identifier: AGPL-3.0-only */
import { expect } from '@playwright/test';
import { test } from '../audio-editor-test-fixtures.js';
import { handbookPlan } from '../../../scripts/lib/product-web-routing.mjs';

const BASE = handbookPlan('soundscaper').scope;
const SECTION_ROUTE = `${BASE}guides/convert-and-edit-files/`;
const SECTION_TITLE = 'How to convert and edit files';

test('readers find the file section in the how-to overview and open the WAV guide from the sidebar', async ({ page, isMobile }) => {
	await page.goto(`${BASE}guides/`);
	const article = page.getByRole('main');
	await expect(article.getByRole('link', { name: SECTION_TITLE, exact: true })).toHaveAttribute('href', SECTION_ROUTE);

	if (isMobile) await page.getByRole('button', { name: /menu/iu }).click();
	const sidebar = page.getByRole('navigation', { name: 'Main', exact: true });
	await sidebar.locator('summary').filter({ hasText: SECTION_TITLE }).click();
	const title = 'How to convert and edit WAV files';
	await sidebar.getByRole('link', { name: title, exact: true }).click();
	await expect(page).toHaveURL(url => url.pathname === `${SECTION_ROUTE}wav/`);
	await expect(article.getByRole('heading', { name: title, level: 1 })).toBeVisible();
	await expect(article.getByRole('listitem').filter({ hasText: /File\s*[→>]\s*Import/u }).first()).toBeVisible();
	const editingStep = article.getByRole('listitem').filter({ hasText: 'Trim audio outside selection' });
	await expect(editingStep).toBeVisible();
	await expect(editingStep).toContainText('Optional');
	await expect(editingStep).toContainText('Ctrl+T');
	await expect(article.getByRole('listitem').filter({ hasText: /File\s*[→>]\s*Export audio/u }).first()).toBeVisible();
});

test('readers can tell how to convert an import-only format from Import and export', async ({ page }) => {
	await page.goto(`${BASE}projects-and-data/import-and-export/`);
	const article = page.getByRole('main');
	await article.getByRole('link', { name: SECTION_TITLE, exact: true }).click();
	await expect(page).toHaveURL(url => url.pathname === SECTION_ROUTE);
	await expect(article.getByRole('heading', { name: SECTION_TITLE, level: 1 })).toBeVisible();

	const title = 'How to convert and edit REX and REX2 files';
	await article.getByRole('link', { name: title, exact: true }).click();
	await expect(page).toHaveURL(url => url.pathname === `${SECTION_ROUTE}rex/`);
	await expect(article.getByRole('heading', { name: title, level: 1 })).toBeVisible();
	await expect(article.getByText(/import[ -]only/iu).first()).toBeVisible();
	await expect(article.getByRole('listitem').filter({ hasText: /File\s*[→>]\s*Export audio/u }).first()).toBeVisible();
});

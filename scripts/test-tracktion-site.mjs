/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { chromium, firefox, webkit } from 'playwright-core';

import { verifyTracktionClipEffectPlayback } from './lib/tracktion-clip-effect-playback-check.ts';
import { verifyTracktionExistingUi } from './lib/tracktion-existing-ui-check.ts';
import { verifyTracktionExportAudio } from './lib/tracktion-export-audio-check.ts';
import { verifyTracktionWebLegacyProject } from './lib/tracktion-legacy-project-check.ts';
import { verifyTracktionNarrowMenus, verifyTracktionScrollableMenus } from './lib/tracktion-narrow-menus-check.ts';
import { verifyTracktionPlaySelection } from './lib/tracktion-play-selection-check.ts';
import { verifyTracktionWebRouting } from './lib/tracktion-routing-check.ts';
import { verifyTracktionWebEditor } from './lib/tracktion-web-editor-check.ts';

async function verifyTracktionMenuTheme(page, file) {
	const themeToggle = page.locator('button[data-theme-toggle]');
	const panel = file.locator('..').locator('div');
	const paint = async () => {
		await file.click();
		const styles = await panel.evaluate((element) => ({
			siteScheme: getComputedStyle(element.ownerDocument.documentElement).colorScheme,
			menuScheme: getComputedStyle(element).colorScheme,
			background: getComputedStyle(element).backgroundColor,
		}));
		await file.click();
		return styles;
	};
	const initial = await paint();
	await themeToggle.click();
	const selected = await paint();
	assert.notEqual(selected.siteScheme, initial.siteScheme, 'the sidebar changes the website theme');
	assert.notEqual(selected.background, initial.background, 'the Tracktion menu surface repaints with the website theme');
	assert.equal(selected.menuScheme, selected.siteScheme);
	await themeToggle.click();
	assert.deepEqual(await paint(), initial);
}

async function verifyTracktionPolicy(page, site) {
	const link = page.getByRole('link', { name: 'Privacy & Code signing policy', exact: true });
	const dialog = page.getByRole('dialog', { name: 'Privacy Policy', exact: true });
	await link.focus();
	await page.keyboard.press('Enter');
	await dialog.getByRole('heading', { name: '14. Code signing policy', exact: true }).waitFor({ timeout: 5_000 });
	assert.equal(page.url(), site.href);
	await page.keyboard.press('Escape');
	await dialog.waitFor({ state: 'detached' });
	assert.equal(await link.evaluate((element) => element.ownerDocument.activeElement === element), true);
}

async function verifyTracktionChooserHeldEnter(page, site) {
	await page.goto(site.href);
	await page.getByText('File', { exact: true }).click();
	const open = page.getByRole('button', { name: 'Open projects', exact: true });
	const chooser = page.getByRole('dialog', { name: 'Local projects', exact: true });
	await open.focus();
	await page.keyboard.down('Enter');
	await chooser.waitFor();
	await page.keyboard.down('Enter');
	await page.keyboard.up('Enter');
	assert.equal(await chooser.isVisible(), true, 'holding Enter to open the library must keep the chooser open');
	await chooser.getByRole('button', { name: 'Clipboard destination', exact: true }).focus();
	await page.keyboard.press('Enter');
	await page.getByRole('heading', { name: 'Clipboard destination', exact: true }).waitFor();
}

async function verifyTracktionEmbeddedMicrophonePolicy(browser, site) {
	const page = await browser.newPage();
	try {
		const host = new URL('/__tracktion-microphone-policy-test', site);
		await page.route(host.href, (route) => route.fulfill({
			contentType: 'text/html',
			headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
			body: `<iframe title="Soundscaper" src="/embed${site.pathname}" width="1050" height="650"
				sandbox="allow-scripts allow-same-origin" allow="microphone 'none'; cross-origin-isolated"></iframe>`,
		}));
		await page.goto(host.href);
		const frame = page.frameLocator('iframe');
		await frame.getByRole('heading', { name: 'Soundscaper Tracktion', exact: true }).waitFor();
		assert.equal(await frame.locator('html').evaluate((element) => element.ownerDocument.featurePolicy.allowsFeature('microphone')), false);
		await frame.getByText('File', { exact: true }).click();
		await frame.getByRole('button', { name: 'New project', exact: true }).click();
		const dialog = frame.getByRole('dialog', { name: 'New project', exact: true });
		await dialog.getByRole('textbox').fill('Host disallows recording');
		await dialog.getByRole('button', { name: 'New project', exact: true }).click();
		await frame.getByRole('heading', { name: 'Host disallows recording', exact: true }).waitFor();
		await frame.getByText('Playback and recording', { exact: true }).click();
		assert.equal(await frame.getByRole('button', { name: 'Record onto the active track', exact: true }).count(), 0);
		assert.equal(await frame.getByRole('button', { name: 'Play', exact: true }).isEnabled(), true);
	} finally {
		await page.close();
	}
}

const probe = process.argv.includes('--probe');
const site = new URL(process.argv.slice(2).find((arg) => arg !== '--probe') ?? 'http://127.0.0.1:4321/en/');
for (const browserType of [chromium, firefox, webkit]) {
	const browser = await browserType.launch();
	try {
		if (!probe) {
			await verifyTracktionExistingUi(await browser.newPage(), site);
			await verifyTracktionPlaySelection(await browser.newPage(), site);
			await verifyTracktionExportAudio(await browser.newPage(), site);
			console.log(`${browserType.name()} played and exported through Tracktion from the Soundscaper editor.`);
			continue;
		}
		if (browserType === chromium) await verifyTracktionEmbeddedMicrophonePolicy(browser, site);
		const context = await browser.newContext();
		const page = await context.newPage();
		const engineRequests = [];
		page.on('request', (request) => {
			if (new URL(request.url()).pathname.startsWith('/tracktion/')) engineRequests.push(request.url());
		});
		await page.goto(site.href);
		await page.getByRole('heading', { name: 'Soundscaper Tracktion' }).waitFor();
		assert.equal(await page.evaluate(() => crossOriginIsolated), true);
		assert.deepEqual(engineRequests, [], 'the idle Soundscaper site must defer loading the native engine');
		const editing = page.getByText('Editing tools', { exact: true });
		const file = page.getByText('File', { exact: true });
		const open = page.getByRole('button', { name: 'Open projects', exact: true });
		await verifyTracktionMenuTheme(page, file);
		await verifyTracktionPolicy(page, site);
		await editing.click();
		await file.click();
		assert.equal(await editing.locator('..').getAttribute('open'), null, 'opening File closes the Editing tools menu');
		await open.press('Escape');
		assert.equal(await file.locator('..').getAttribute('open'), null, 'Escape dismisses the open menu');
		assert.equal(await file.evaluate((element) => element === element.ownerDocument.activeElement), true);
		await page.keyboard.press('Enter');
		await open.waitFor();
		await page.getByRole('heading', { name: 'Soundscaper Tracktion', exact: true }).click();
		assert.equal(await file.locator('..').getAttribute('open'), null, 'a click in the workspace dismisses the menu');
		await file.click();
		await open.click();
		const chooser = page.getByRole('dialog', { name: 'Local projects' });
		await chooser.getByRole('button', { name: 'Cancel', exact: true }).click();
		await chooser.waitFor({ state: 'detached' });
		assert.deepEqual(engineRequests, [], 'browsing the local project list must not load the native engine');
		await verifyTracktionWebEditor(page, site.origin, site.pathname);
		assert.ok(engineRequests.some((url) => url.endsWith('/tracktion/edit-core.wasm')), 'the regular site must run the Tracktion WASM core');
		await page.close();
		await verifyTracktionChooserHeldEnter(await context.newPage(), site);
		await context.close();
		const short = await browser.newPage({ viewport: { width: 768, height: 800 } });
		await verifyTracktionScrollableMenus(short, site);
		await short.close();
		const narrow = await browser.newPage({ viewport: { width: 320, height: 650 }, hasTouch: true, isMobile: browserType !== firefox });
		await verifyTracktionNarrowMenus(narrow, site);
		await narrow.close();
		await verifyTracktionClipEffectPlayback(browser, site);
		const legacy = await browser.newPage();
		try { await verifyTracktionWebLegacyProject(legacy, site); }
		finally { await legacy.close(); }
		const routing = await browser.newPage();
		try { await verifyTracktionWebRouting(routing, site); }
		finally { await routing.close(); }
		console.log(`${browserType.name()} passed the regular Soundscaper site workflow.`);
	} finally {
		await browser.close();
	}
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import { PRODUCT_IDS } from '../../src/common/product-identities.js';

// The shape of a browser-test run: which product answers on which loopback
// origin, and which directory that origin is served out of. It is deliberately
// free of the build — Playwright's configuration, the site builder, and the
// Chromium coverage collector all need the same answer, and only one of them
// should have to carry Vite and the build guards to get it.

export const BROWSER_PRODUCT_FIXTURE_ROOT = '.wrangler/browser-products';

export { PRODUCT_IDS } from '../../src/common/product-identities.js';
const TRANSFER_PEERS = Object.freeze({
	soundscaper: 'framescaper', framescaper: 'soundscaper', lightscaper: 'soundscaper', motionscaper: 'framescaper',
});

/** @typedef {{ productId: string, origin: string, peerOrigin: string, outputDirectory: string }} BrowserProductSite */

/**
 * The production-shaped origins used by the ordinary browser suite.
 *
 * Soundscaper keeps PLAYWRIGHT_PORT for compatibility with focused local runs.
 * Framescaper defaults to the following port, but can be moved independently
 * when two neighboring ports are not available.
 * @param {Record<string, string | undefined>} [environment]
 * @returns {Readonly<{ fixtureRoot: string, sites: readonly BrowserProductSite[] }>}
 */
export function ordinaryBrowserProductSitePlan(environment = process.env) {
	const soundscaperPort = browserPort(environment.PLAYWRIGHT_PORT, 4322, 'PLAYWRIGHT_PORT');
	const framescaperPort = browserPort(
		environment.PLAYWRIGHT_FRAMESCAPER_PORT,
		soundscaperPort + 1,
		'PLAYWRIGHT_FRAMESCAPER_PORT',
	);
	const lightscaperPort = browserPort(
		environment.PLAYWRIGHT_LIGHTSCAPER_PORT,
		soundscaperPort + 2,
		'PLAYWRIGHT_LIGHTSCAPER_PORT',
	);
	const motionscaperPort = browserPort(
		environment.PLAYWRIGHT_MOTIONSCAPER_PORT,
		soundscaperPort + 3,
		'PLAYWRIGHT_MOTIONSCAPER_PORT',
	);
	if (new Set([soundscaperPort, framescaperPort, lightscaperPort, motionscaperPort]).size !== PRODUCT_IDS.length) {
		throw new Error('The editor Playwright origins must use different ports.');
	}
	return productSitePlan({
		fixtureRoot: BROWSER_PRODUCT_FIXTURE_ROOT,
		soundscaperOrigin: `http://127.0.0.1:${String(soundscaperPort)}`,
		framescaperOrigin: `http://127.0.0.1:${String(framescaperPort)}`,
		lightscaperOrigin: `http://127.0.0.1:${String(lightscaperPort)}`,
		motionscaperOrigin: `http://127.0.0.1:${String(motionscaperPort)}`,
		products: browserProducts(environment.SCAPE_BROWSER_PRODUCTS),
	});
}

/** A build descriptor retains its product identity independently of run selection. */
export function browserProductSiteForBuild(productId, environment = process.env) {
	if (!PRODUCT_IDS.includes(productId)) {
		throw new Error(`Unsupported browser build product: ${String(productId)}.`);
	}
	return siteFor(ordinaryBrowserProductSitePlan({ ...environment, SCAPE_BROWSER_PRODUCTS: productId }), productId);
}

function browserProducts(value) {
	if (value === undefined || value === '') return PRODUCT_IDS;
	const selected = value.split(',').map(product => product.trim());
	if (selected.some(product => !PRODUCT_IDS.includes(product)) || new Set(selected).size !== selected.length) {
		throw new TypeError('SCAPE_BROWSER_PRODUCTS must select unique known browser products separated by commas.');
	}
	return PRODUCT_IDS.filter(product => selected.includes(product));
}

/** A Vite production-preview descriptor safe to put directly in Playwright config. */
export function vitePreviewServer(site, readinessPath = '/en/') {
	assertSite(site);
	if (typeof readinessPath !== 'string' || !readinessPath.startsWith('/')) {
		throw new TypeError('A browser-product readiness path must be absolute.');
	}
	const port = new URL(site.origin).port;
	return {
		command: 'node node_modules/vite/bin/vite.js preview '
			+ `--outDir ${site.outputDirectory} --host 127.0.0.1 --port ${port} `
			+ '--strictPort --logLevel error',
		url: `${site.origin}${readinessPath}`,
		env: { SCAPE_PRODUCT: site.productId },
		reuseExistingServer: false,
		timeout: 120_000,
	};
}

function productSitePlan({ fixtureRoot, soundscaperOrigin, framescaperOrigin, lightscaperOrigin, motionscaperOrigin, products }) {
	const origins = Object.freeze({
		soundscaper: browserOrigin(soundscaperOrigin, 'Soundscaper browser origin'),
		framescaper: browserOrigin(framescaperOrigin, 'Framescaper browser origin'),
		lightscaper: browserOrigin(lightscaperOrigin, 'Lightscaper browser origin'),
		motionscaper: browserOrigin(motionscaperOrigin, 'Motionscaper browser origin'),
	});
	const sites = products.map((productId) => Object.freeze({
		productId,
		origin: origins[productId],
		peerOrigin: origins[TRANSFER_PEERS[productId]],
		outputDirectory: `${fixtureRoot}/${productId}`,
	}));
	return Object.freeze({ fixtureRoot, sites: Object.freeze(sites) });
}

function browserPort(value, fallback, variable) {
	const port = value === undefined || value === '' ? fallback : Number(value);
	if (!Number.isSafeInteger(port) || port < 1024 || port > 65_535) {
		throw new Error(`${variable} must be an integer port from 1024 through 65535.`);
	}
	return port;
}

function browserOrigin(value, label) {
	const url = new URL(value);
	if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1'
		|| !url.port || url.pathname !== '/' || url.search || url.hash) {
		throw new Error(`${label} must be an http://127.0.0.1:<port> origin.`);
	}
	return url.origin;
}

/** Authenticate a nonempty subset while retaining each product's peer identity. */
export function assertPlan(plan) {
	if (!plan || !Array.isArray(plan.sites) || plan.sites.length === 0 || plan.sites.length > PRODUCT_IDS.length) {
		throw new TypeError('A browser-product site plan must contain a nonempty subset of products.');
	}
	for (const site of plan.sites) assertSite(site);
	for (const field of ['productId', 'origin', 'outputDirectory']) {
		if (new Set(plan.sites.map(site => site[field])).size !== plan.sites.length) {
			throw new TypeError(`Browser-product plans require unique ${field} values.`);
		}
	}
	for (const site of plan.sites) {
		const peer = plan.sites.find(candidate => candidate.productId === TRANSFER_PEERS[site.productId]);
		if (peer && site.peerOrigin !== peer.origin) throw new TypeError('Browser-product peer origins must match the selected peer.');
	}
}

/** Reject anything that is not a valid single-product descriptor. */
export function assertSite(site) {
	if (!site || !PRODUCT_IDS.includes(site.productId)) {
		throw new TypeError('A browser-product site descriptor has an invalid product id.');
	}
	browserOrigin(site.origin, `${site.productId} browser origin`);
	browserOrigin(site.peerOrigin, `${site.productId} peer browser origin`);
	if (site.origin === site.peerOrigin) throw new TypeError('Browser-product and peer origins must be different.');
	for (const value of [site.outputDirectory]) {
		if (typeof value !== 'string'
			|| !/^\.wrangler\/[A-Za-z0-9_./-]+$/u.test(value)
			|| value.split('/').includes('..')) {
			throw new TypeError(`The ${site.productId} browser fixture path is invalid.`);
		}
	}
}

/** The one descriptor a plan holds for a product. */
export function siteFor(plan, productId) {
	const site = plan.sites.find((candidate) => candidate.productId === productId);
	if (!site) throw new Error(`The browser-product site plan omits ${productId}.`);
	return site;
}

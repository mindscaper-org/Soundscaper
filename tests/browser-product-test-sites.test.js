/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, relative, resolve } from 'node:path';
import test from 'node:test';

import {
	ordinaryBrowserProductSitePlan,
	prepareOrdinaryBrowserProductSites,
	recordBrowserProductSiteEvidence,
	vitePreviewServer,
	verifyBrowserProductSite,
} from '../scripts/lib/browser-product-test-sites.mjs';

test('ordinary browser product sites use separate validated loopback origins', () => {
	const plan = ordinaryBrowserProductSitePlan({
		PLAYWRIGHT_PORT: '4510',
		PLAYWRIGHT_FRAMESCAPER_PORT: '4517',
		PLAYWRIGHT_LIGHTSCAPER_PORT: '4518',
	});
	assert.deepEqual(plan.sites.map(({ productId, origin, peerOrigin }) => ({ productId, origin, peerOrigin })), [
		{ productId: 'soundscaper', origin: 'http://127.0.0.1:4510', peerOrigin: 'http://127.0.0.1:4517' },
		{ productId: 'framescaper', origin: 'http://127.0.0.1:4517', peerOrigin: 'http://127.0.0.1:4510' },
		{ productId: 'lightscaper', origin: 'http://127.0.0.1:4518', peerOrigin: 'http://127.0.0.1:4510' },
		{ productId: 'motionscaper', origin: 'http://127.0.0.1:4513', peerOrigin: 'http://127.0.0.1:4517' },
	]);
	const server = vitePreviewServer(plan.sites[1]);
	assert.equal(server.url, 'http://127.0.0.1:4517/en/');
	assert.match(server.command, /vite\.js preview --outDir \.wrangler\/browser-products\/framescaper/u);
	assert.match(server.command, /--host 127\.0\.0\.1/u);
	assert.match(server.command, /--port 4517/u);
	assert.match(server.command, /--strictPort/u);
	assert.deepEqual(server.env, { SCAPE_PRODUCT: 'framescaper' });
	assert.equal(server.ignoreHTTPSErrors, undefined);
	const motion = ordinaryBrowserProductSitePlan({ PLAYWRIGHT_MOTIONSCAPER_PORT: '4519' }).sites[3];
	assert.equal(motion.origin, 'http://127.0.0.1:4519');
	assert.equal(vitePreviewServer(motion).url, 'http://127.0.0.1:4519/en/');
	assert.match(vitePreviewServer(motion).command, /--outDir \.wrangler\/browser-products\/motionscaper/u);
	for (const port of ['4510', '4517']) {
		assert.throws(() => ordinaryBrowserProductSitePlan({
			PLAYWRIGHT_PORT: '4510', PLAYWRIGHT_FRAMESCAPER_PORT: '4517', PLAYWRIGHT_MOTIONSCAPER_PORT: port,
		}), /different ports/u);
	}

	assert.throws(
		() => ordinaryBrowserProductSitePlan({
			PLAYWRIGHT_PORT: '4510',
			PLAYWRIGHT_FRAMESCAPER_PORT: '4510',
		}),
		/different ports/u,
	);
	assert.throws(
		() => ordinaryBrowserProductSitePlan({ PLAYWRIGHT_PORT: 'not-a-port' }),
		/integer port/u,
	);
	assert.throws(() => ordinaryBrowserProductSitePlan({
		PLAYWRIGHT_LIGHTSCAPER_PORT: '4323',
	}), /different ports/u);
});

test('ordinary site preparation authenticates both peer products before copying Soundscaper unchanged', async () => {
	const directory = await browserFixtureDirectory();
	const relativeDirectory = relative(resolve('.'), directory).split('\\').join('/');
	const plan = {
		sites: [
			browserSite('soundscaper', '4540', `${relativeDirectory}/soundscaper`),
			browserSite('framescaper', '4541', `${relativeDirectory}/framescaper`),
			browserSite('lightscaper', '4542', `${relativeDirectory}/lightscaper`),
		],
	};
	const soundscaperSource = `${relativeDirectory}/soundscaper-source`;
	const productionRedirect = '/framescaper/en/ https://framescaper.org/en/ 301\n';
	try {
		await writeBrowserProductFixture(resolve(soundscaperSource), 'soundscaper', productionRedirect);
		await writeBrowserProductFixture(resolve(plan.sites[1].outputDirectory), 'framescaper');
		await recordBrowserProductSiteEvidence(plan.sites[1]);
		await writeBrowserProductFixture(resolve(plan.sites[2].outputDirectory), 'lightscaper');
		await recordBrowserProductSiteEvidence(plan.sites[2]);
		await writeFile(resolve(plan.sites[1].outputDirectory, '_headers'), 'corrupted\n', 'utf8');

		await assert.rejects(
			() => prepareOrdinaryBrowserProductSites(plan, { soundscaperBuildDirectory: soundscaperSource }),
			/verified framescaper browser file changed/u,
		);
		await assert.rejects(
			() => readFile(resolve(plan.sites[0].outputDirectory, '_redirects'), 'utf8'),
			/ENOENT/u,
			'the Soundscaper copy must not begin before Framescaper authenticates',
		);

		await writeFile(resolve(plan.sites[1].outputDirectory, '_headers'), 'headers\n', 'utf8');
		await writeFile(resolve(plan.sites[2].outputDirectory, '_headers'), 'corrupted\n', 'utf8');
		await assert.rejects(
			() => prepareOrdinaryBrowserProductSites(plan, { soundscaperBuildDirectory: soundscaperSource }),
			/verified lightscaper browser file changed/u,
		);
		await assert.rejects(
			() => readFile(resolve(plan.sites[0].outputDirectory, '_redirects'), 'utf8'),
			/ENOENT/u,
			'the Soundscaper copy must wait for every other product artifact to authenticate',
		);
		await writeFile(resolve(plan.sites[2].outputDirectory, '_headers'), 'headers\n', 'utf8');
		await prepareOrdinaryBrowserProductSites(plan, { soundscaperBuildDirectory: soundscaperSource });
		assert.equal(
			await readFile(resolve(plan.sites[0].outputDirectory, '_redirects'), 'utf8'),
			productionRedirect,
		);
		await assert.doesNotReject(() => verifyBrowserProductSite(plan.sites[0]));
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test('browser product evidence detects a corrupted downloaded build', async () => {
	const directory = await browserFixtureDirectory();
	const relativeDirectory = relative(resolve('.'), directory).split('\\').join('/');
	const site = Object.freeze({
		productId: 'framescaper',
		origin: 'http://127.0.0.1:4531',
		peerOrigin: 'http://127.0.0.1:4530',
		outputDirectory: relativeDirectory,
	});
	try {
		await mkdir(resolve(directory, 'en'), { recursive: true });
		for (const [path, contents] of [
			['en/index.html', '<html data-product="framescaper"></html>'],
			['_headers', '/*\n\tX-Content-Type-Options: nosniff\n'],
			['_redirects', '# no retired routes\n'],
			['offline-shell.json', '{}\n'],
			['service-worker.js', 'addEventListener("fetch", () => {});\n'],
			['manifest-framescaper.webmanifest', '{}\n'],
		]) await writeFile(resolve(directory, path), contents, 'utf8');
		await recordBrowserProductSiteEvidence(site);
		await assert.doesNotReject(() => verifyBrowserProductSite(site));
		await writeFile(resolve(directory, '_headers'), 'corrupted\n', 'utf8');
		await assert.rejects(() => verifyBrowserProductSite(site), /browser file changed: _headers/u);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

async function browserFixtureDirectory() {
	const root = resolve('.wrangler');
	await mkdir(root, { recursive: true });
	const directory = await mkdtemp(resolve(root, 'browser-product-site-test-'));
	assert.match(basename(directory), /^browser-product-site-test-/u);
	return directory;
}

function browserSite(productId, port, outputDirectory) {
	const peerPort = { soundscaper: '4541', framescaper: '4540', lightscaper: '4540', motionscaper: '4541' }[productId];
	return Object.freeze({
		productId,
		origin: `http://127.0.0.1:${port}`,
		peerOrigin: `http://127.0.0.1:${peerPort}`,
		outputDirectory,
	});
}

async function writeBrowserProductFixture(directory, productId, redirects = '# no redirects\n') {
	await mkdir(resolve(directory, 'en'), { recursive: true });
	for (const [path, contents] of [
		['en/index.html', `<html data-product="${productId}"></html>`],
		['_headers', 'headers\n'],
		['_redirects', redirects],
		['offline-shell.json', '{}\n'],
		['service-worker.js', 'addEventListener("fetch", () => {});\n'],
		[`manifest-${productId}.webmanifest`, '{}\n'],
	]) await writeFile(resolve(directory, path), contents, 'utf8');
}

test('prepared consumer sites authenticate served bytes without requiring absent coverage maps', async context => {
	const directory = await browserFixtureDirectory();
	context.after(() => rm(directory, { recursive: true, force: true }));
	const outputRoot = relative(resolve('.'), directory).split('\\').join('/');
	const plan = { sites: [browserSite('soundscaper', '4540', `${outputRoot}/soundscaper`),
		browserSite('framescaper', '4541', `${outputRoot}/framescaper`),
		browserSite('lightscaper', '4542', `${outputRoot}/lightscaper`)] };
	for (const site of plan.sites) {
		await writeBrowserProductFixture(resolve(site.outputDirectory), site.productId);
		await mkdir(`${site.outputDirectory}-source-maps`);
		await writeFile(resolve(`${site.outputDirectory}-source-maps`, 'editor.js.map'), 'original map');
		await recordBrowserProductSiteEvidence(site);
		await rm(`${site.outputDirectory}-source-maps`, { recursive: true });
	}
	const before = await readFile(resolve(plan.sites[0].outputDirectory, '.browser-product-build.json'), 'utf8');
	await prepareOrdinaryBrowserProductSites(plan, {
		reusePrepared: true, soundscaperBuildDirectory: `${outputRoot}/absent-producer`, sourceMaps: false,
	});
	assert.equal(await readFile(resolve(plan.sites[0].outputDirectory, '.browser-product-build.json'), 'utf8'), before);
	await assert.rejects(() => prepareOrdinaryBrowserProductSites(plan, { reusePrepared: true, sourceMaps: true }), /source.map.*inventory/u);
	for (const site of plan.sites) {
		const headers = resolve(site.outputDirectory, '_headers'), before = await readFile(headers);
		await writeFile(headers, 'tampered');
		await assert.rejects(() => prepareOrdinaryBrowserProductSites(plan, { reusePrepared: true, sourceMaps: false }),
			new RegExp(`verified ${site.productId} browser file changed`, 'u'));
		await writeFile(headers, before);
	}
});

test('coverage consumers require every recorded source map and authenticate its bytes', async context => {
	const directory = await browserFixtureDirectory();
	context.after(() => rm(directory, { recursive: true, force: true }));
	const site = browserSite('soundscaper', '4540', relative(resolve('.'), directory).split('\\').join('/'));
	await writeBrowserProductFixture(directory, 'soundscaper');
	await recordBrowserProductSiteEvidence(site);
	await assert.rejects(() => verifyBrowserProductSite(site, { sourceMaps: true }), /requires.*source maps/u);
	await mkdir(`${directory}-source-maps`);
	context.after(() => rm(`${directory}-source-maps`, { recursive: true, force: true }));
	const map = resolve(`${directory}-source-maps`, 'editor.js.map');
	await writeFile(map, 'original map');
	await recordBrowserProductSiteEvidence(site);
	await assert.doesNotReject(() => verifyBrowserProductSite(site, { sourceMaps: true }));
	await writeFile(map, 'changed map');
	await assert.doesNotReject(() => verifyBrowserProductSite(site, { sourceMaps: false }));
	await assert.rejects(() => verifyBrowserProductSite(site, { sourceMaps: true }), /source map changed/u);
});

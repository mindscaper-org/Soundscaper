/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
	BROWSER_PRODUCT_ORIGINS_VARIABLE,
	resolveBrowserProductTestUrl,
} from './browser/helpers/browser-product-test-url.js';

const PRODUCT_ORIGINS = JSON.stringify({
	soundscaper: 'http://127.0.0.1:4322',
	framescaper: 'http://127.0.0.1:4323',
	lightscaper: 'http://127.0.0.1:4324',
	motionscaper: 'http://127.0.0.1:4325',
});

test('ordinary browser helpers route each legacy product path to its real origin', () => {
	const environment = { [BROWSER_PRODUCT_ORIGINS_VARIABLE]: PRODUCT_ORIGINS };
	assert.equal(
		resolveBrowserProductTestUrl('/framescaper/embed/de/?project=project-1', environment),
		'http://127.0.0.1:4323/embed/de/?project=project-1',
	);
	assert.equal(
		resolveBrowserProductTestUrl('/embed/en/', environment),
		'http://127.0.0.1:4322/embed/en/',
	);
	assert.equal(resolveBrowserProductTestUrl('/lightscaper/embed/fr/', environment),
		'http://127.0.0.1:4324/embed/fr/');
	assert.equal(resolveBrowserProductTestUrl('/lightscaper', environment), 'http://127.0.0.1:4324/');
	assert.equal(resolveBrowserProductTestUrl('/motionscaper/en/?project=motion-1', environment),
		'http://127.0.0.1:4325/en/?project=motion-1');
	assert.equal(resolveBrowserProductTestUrl('/motionscaper', environment), 'http://127.0.0.1:4325/');
	assert.equal(
		resolveBrowserProductTestUrl('https://127.0.0.1:4999/embed/en/', environment),
		'https://127.0.0.1:4999/embed/en/',
		'explicit dual-origin and packaged-runtime URLs must remain authoritative',
	);
});

test('non-ordinary Playwright configurations retain their own relative paths', () => {
	assert.equal(resolveBrowserProductTestUrl('/framescaper/de/', {}), '/framescaper/de/');
	assert.throws(
		() => resolveBrowserProductTestUrl('/en/', { [BROWSER_PRODUCT_ORIGINS_VARIABLE]: '{}' }),
		/must name loopback product origins/u,
	);
});

test('a packaged two-product origin map remains usable while absent targets refuse', () => {
	const environment = { [BROWSER_PRODUCT_ORIGINS_VARIABLE]: JSON.stringify({
		soundscaper: 'http://127.0.0.1:4322', framescaper: 'http://127.0.0.1:4323',
	}) };
	assert.equal(resolveBrowserProductTestUrl('/framescaper/en/', environment), 'http://127.0.0.1:4323/en/');
	assert.throws(() => resolveBrowserProductTestUrl('/lightscaper/en/', environment), /omits lightscaper/u);
});

test('browser origin maps reject duplicate origins and unregistered products', () => {
	for (const origins of [
		{ soundscaper: 'http://127.0.0.1:4322', lightscaper: 'http://127.0.0.1:4322' },
		{ unknownscaper: 'http://127.0.0.1:4324' },
	]) assert.throws(() => resolveBrowserProductTestUrl('/en/', {
		[BROWSER_PRODUCT_ORIGINS_VARIABLE]: JSON.stringify(origins),
	}), /distinct|registered/u);
});

test('a single-product run routes its selected photo application and rejects absent peers', () => {
	for (const [productId, path, origin] of [
		['soundscaper', '/en/', 'http://127.0.0.1:4322'],
		['framescaper', '/framescaper/en/', 'http://127.0.0.1:4323'],
		['lightscaper', '/lightscaper/en/', 'http://127.0.0.1:4324'],
		['motionscaper', '/motionscaper/en/', 'http://127.0.0.1:4325'],
	]) {
		const environment = { [BROWSER_PRODUCT_ORIGINS_VARIABLE]: JSON.stringify({ [productId]: origin }) };
		assert.equal(resolveBrowserProductTestUrl(path, environment), `${origin}/en/`);
		const absent = productId === 'soundscaper' ? '/lightscaper/en/' : '/en/';
		assert.throws(() => resolveBrowserProductTestUrl(absent, environment), /omits/u);
	}
});

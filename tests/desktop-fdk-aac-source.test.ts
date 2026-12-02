/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { fetchDesktopFdkAacSource } from '../scripts/lib/desktop-fdk-aac-staging.mjs';

test('FDK AAC source acquisition tries the upstream redirect and checks its digest', async () => {
	const urls: URL[] = [];
	await assert.rejects(fetchDesktopFdkAacSource({
		fetchImpl: async (input) => {
			const url = new URL(String(input));
			urls.push(url);
			if (urls.length === 1) throw new DOMException('Primary source timed out', 'TimeoutError');
			const response = new Response(new Uint8Array(2_518_649));
			Object.defineProperty(response, 'url', { value: urls[0]?.href });
			return response;
		},
	}), (error: unknown) => {
		assert.ok(error instanceof AggregateError);
		const [primary, fallback]: unknown[] = error.errors;
		assert.ok(primary instanceof Error);
		assert.ok(fallback instanceof Error);
		assert.match(String(primary.cause), /Primary source timed out/u);
		assert.match(String(fallback.cause), /digest does not match/u);
		return true;
	});
	assert.equal(urls.length, 2);
	assert.notEqual(urls[0]?.hostname, urls[1]?.hostname);
	for (const url of urls) {
		assert.equal(url.protocol, 'https:');
		assert.match(url.pathname, /\/v2\.0\.3(?:\.tar\.gz)?$/u);
	}
});

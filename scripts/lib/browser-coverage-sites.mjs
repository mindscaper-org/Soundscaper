/* SPDX-License-Identifier: AGPL-3.0-only */

import { isAbsolute } from 'node:path';

/** @param {string | undefined} serialized */
export function parseCoverageSites(serialized) {
	if (serialized === undefined) return null;
	let sites;
	try { sites = JSON.parse(serialized); }
	catch (error) {
		throw new TypeError('SCAPE_BROWSER_COVERAGE_SITES must be valid JSON.', { cause: error });
	}
	if (!Array.isArray(sites) || sites.length === 0) {
		throw new TypeError('SCAPE_BROWSER_COVERAGE_SITES must name at least one site.');
	}
	const origins = new Set();
	for (const site of sites) {
		if (!site || typeof site !== 'object' || Array.isArray(site)
			|| typeof site.productId !== 'string' || !/^[a-z][a-z0-9-]*$/u.test(site.productId)
			|| typeof site.origin !== 'string' || new URL(site.origin).origin !== site.origin
			|| typeof site.outputDirectory !== 'string' || !isAbsolute(site.outputDirectory)) {
			throw new TypeError('SCAPE_BROWSER_COVERAGE_SITES contains an invalid site.');
		}
		if (origins.has(site.origin)) {
			throw new TypeError('SCAPE_BROWSER_COVERAGE_SITES contains a duplicate origin.');
		}
		origins.add(site.origin);
	}
	return sites;
}

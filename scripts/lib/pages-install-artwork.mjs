/* SPDX-License-Identifier: AGPL-3.0-only */

import { productIconNames } from './product-web-manifest.mjs';

/**
 * The artwork, icon and manifest each product installs, by product.
 *
 * Only the products this build serves emit these, so the audit list follows the
 * build's routing rather than naming both products unconditionally.
 */
const PRODUCT_INSTALL_ARTWORK = Object.freeze({
	soundscaper: Object.freeze([
		'/offline-icons/soundscaper-180.png',
		'/manifest-soundscaper.webmanifest',
	]),
	framescaper: Object.freeze([
		'/offline-icons/framescaper-180.png',
		'/manifest-framescaper.webmanifest',
	]),
	lightscaper: Object.freeze([]),
	motionscaper: Object.freeze([]),
});

/**
 * Install artwork a product starts serving with the build that introduces it.
 *
 * The pre-deploy gate reads the deployment that is already live — the
 * predecessor of the build in hand — so a file this build is the first to emit
 * cannot be required of it. Requiring it there would fail the only deploy that
 * could ever publish it, and nothing would clear the failure. These paths are
 * therefore audited after publication and only there, by the same fail-closed
 * verifier, exactly as a retired route is.
 *
 * Move an entry into `PRODUCT_INSTALL_ARTWORK` once a deployment carrying it is
 * live: from then on the predecessor has it too, and the stricter pre-deploy
 * requirement is the one that belongs.
 *
 * `includePending` therefore follows `includeRetired` by default. Both describe
 * the build being deployed rather than its predecessor, and every caller that
 * audits one audits the other.
 */
const PRODUCT_PENDING_INSTALL_ARTWORK = Object.freeze({
	soundscaper: Object.freeze([
		'/logo/soundscaper.svg',
		'/logo/mindscaper.svg',
		'/offline-icons/soundscaper-maskable-192.png',
		'/offline-icons/soundscaper-maskable-512.png',
		'/install-screenshots/soundscaper-narrow.png',
		'/install-screenshots/soundscaper-wide.png',
	]),
	framescaper: Object.freeze([
		'/logo/framescaper.svg',
		'/logo/mindscaper.svg',
		'/offline-icons/framescaper-maskable-192.png',
		'/offline-icons/framescaper-maskable-512.png',
		'/install-screenshots/framescaper-narrow.png',
		'/install-screenshots/framescaper-wide.png',
	]),
	lightscaper: Object.freeze([
		'/manifest-lightscaper.webmanifest',
		'/logo/lightscaper.svg',
		'/logo/mindscaper.svg',
		...productIconNames('lightscaper').map(name => `/offline-icons/${name}.png`),
	]),
	motionscaper: Object.freeze([
		'/manifest-motionscaper.webmanifest',
		'/logo/motionscaper.svg',
		'/logo/mindscaper.svg',
		'/offline-icons/motionscaper-180.png',
		'/offline-icons/motionscaper-192.png',
		'/offline-icons/motionscaper-512.png',
		'/offline-icons/motionscaper-maskable-192.png',
		'/offline-icons/motionscaper-maskable-512.png',
	]),
});

export function pagesInstallArtworkPaths(productId, includePending) {
	const stable = PRODUCT_INSTALL_ARTWORK[productId];
	return includePending ? [...stable, ...PRODUCT_PENDING_INSTALL_ARTWORK[productId]] : stable;
}

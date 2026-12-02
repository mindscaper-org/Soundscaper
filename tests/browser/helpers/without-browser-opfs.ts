/* SPDX-License-Identifier: AGPL-3.0-only */

import type { Page } from '@playwright/test';

/** Exercise the application's native IndexedDB path when OPFS is unavailable. */
export async function withoutBrowserOpfs(page: Page): Promise<void> {
	await page.addInitScript(() => {
		const storage = navigator.storage;
		if (storage) Object.defineProperty(Object.getPrototypeOf(storage), 'getDirectory', { configurable: true, value: undefined });
	});
}

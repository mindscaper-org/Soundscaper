/* SPDX-License-Identifier: AGPL-3.0-only */
import { MOTION_LINK_SPECS } from './scripts/lib/motion-link-browser-specs.mjs';
import { defineConfig, devices } from '@playwright/test';
import { resolve } from 'node:path';
const framePort = Number(process.env.PLAYWRIGHT_LINK_FRAME_PORT || 4345), motionPort = Number(process.env.PLAYWRIGHT_LINK_MOTION_PORT || 4346);
const frameOrigin = `http://127.0.0.1:${framePort}`, motionOrigin = `http://127.0.0.1:${motionPort}`;
export default defineConfig({
	testDir: './tests/browser', testMatch: MOTION_LINK_SPECS.map(file => `**/${file}`), workers: 1, timeout: 90_000,
	forbidOnly: Boolean(process.env.CI), expect: { timeout: 15_000 }, reporter: 'list', outputDir: 'test-results',
	// Each serialized case owns both exact origins through its coverage collector's teardown.
	use: { browserCoverageSites: [
		{ productId: 'framescaper', origin: frameOrigin, outputDirectory: resolve('.wrangler/motionscaper-links/framescaper') },
		{ productId: 'motionscaper', origin: motionOrigin, outputDirectory: resolve('.wrangler/motionscaper-links/motionscaper') },
	], baseURL: frameOrigin, actionTimeout: 15_000, serviceWorkers: 'block', storageState: { cookies: [], origins: [] }, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
	projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});

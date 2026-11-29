/* SPDX-License-Identifier: AGPL-3.0-only */

import { chromium, firefox, webkit } from 'playwright-core';
import { verifyTracktionExistingUi } from './lib/tracktion-existing-ui-check.ts';
import { verifyTracktionExportAudio } from './lib/tracktion-export-audio-check.ts';
import { verifyTracktionPlaySelection } from './lib/tracktion-play-selection-check.ts';

const args = process.argv.slice(2);
if (args.length > 1 || args[0]?.startsWith('--')) {
	throw new Error('Usage: test-tracktion-site.mjs [EDITOR_URL]');
}
const site = new URL(args[0] ?? 'http://127.0.0.1:4321/en/');
for (const browserType of [chromium, firefox, webkit]) {
	const browser = await browserType.launch();
	try {
		await verifyTracktionExistingUi(await browser.newPage(), site);
		await verifyTracktionPlaySelection(await browser.newPage(), site);
		await verifyTracktionExportAudio(await browser.newPage(), site);
		console.log(`${browserType.name()} played and exported through Tracktion from the Soundscaper editor.`);
	} finally {
		await browser.close();
	}
}

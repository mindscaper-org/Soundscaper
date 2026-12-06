/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { extractJob, readWorkflow } from './helpers/workflow-jobs.js';

const SOURCE_MAP_ARTIFACTS = Object.freeze([
	['verified-site-source-maps', '.wrangler/browser-products/soundscaper-source-maps'],
	['verified-framescaper-site-source-maps', '.wrangler/browser-products/framescaper-source-maps'],
	['verified-lightscaper-site-source-maps', '.wrangler/browser-products/lightscaper-source-maps', 'lightscaper'],
	['verified-motionscaper-site-source-maps', '.wrangler/browser-products/motionscaper-source-maps', 'motionscaper'],
]);

test('Chromium coverage and every Lightscaper and Motion map consumer receive authenticated source maps', async () => {
	const workflow = await readWorkflow('quality-suites.yml');
	const downloads = extractJob(workflow, 'browser').split(/\n {6}- /u)
		.filter(step => /uses: actions\/download-artifact@/u.test(step));
	for (const [name, path, product] of SOURCE_MAP_ARTIFACTS) {
		const matching = downloads.filter(step => step.includes(`name: ${name}-\${{ inputs.scope }}\n`));
		assert.equal(matching.length, 1, `Chromium must download ${name} exactly once`);
		assert.ok(matching[0].includes(`path: ${path}\n`), `${name} must land at its consumed path`);
		if (product) {
			const admission = `if: contains(fromJSON(needs.build.outputs.sites), '${product}')`;
			assert.ok(matching[0].includes(admission), `WebKit must receive ${product} maps when it receives the site`);
			const firefox = extractJob(workflow, 'firefox').split(/\n {6}- /u)
				.find(step => step.includes(`name: ${name}-\${{ inputs.scope }}\n`));
			assert.ok(firefox?.includes(admission), `Firefox must receive ${product} maps when it receives the site`);
			assert.ok(firefox.includes(`path: ${path}\n`), `${name} must land at its consumed path`);
		} else {
			assert.match(matching[0], /if: matrix\.project == 'chromium'/u);
			assert.ok(!extractJob(workflow, 'firefox').includes(`name: ${name}-\${{ inputs.scope }}\n`));
		}
	}
});

test('the producer publishes prepared Soundscaper bytes and consumers authenticate them unchanged', async () => {
	const workflow = await readWorkflow('quality-suites.yml');
	const producer = extractJob(workflow, 'build');
	for (const product of ['framescaper', 'lightscaper']) {
		assert.ok(producer.indexOf('run: npm run prepare:browser:products') > producer.indexOf(`run: npm run build:browser:${product}`));
	}
	assert.match(producer, /name: verified-soundscaper-browser-site-build-\$\{\{ inputs\.scope \}\}\n\s+path: \.wrangler\/browser-products\/soundscaper\/\n\s+include-hidden-files: true/u);
	for (const name of ['browser', 'firefox']) {
		const job = extractJob(workflow, name);
		assert.match(job, /SCAPE_BROWSER_PRODUCTS_PREPARED: '1'/u);
		assert.match(job, /name: verified-soundscaper-browser-site-build-\$\{\{ inputs\.scope \}\}\n\s+path: \.wrangler\/browser-products\/soundscaper/u);
		assert.doesNotMatch(job, /name: verified-site-build\n\s+path: dist/u);
	}
});

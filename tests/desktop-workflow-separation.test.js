/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { extractJob, npmScriptsRunBy, readWorkflow } from './helpers/workflow-jobs.js';

test('desktop distribution job environments do not reference an unassigned runner', async () => {
	const workflow = await readWorkflow('desktop-preview.yml');
	const jobEnvironments = workflow.matchAll(/^ {4}env:(?: &[\w-]+)?\n(?: {6}[^\n]*\n)*/gmu);
	for (const [environment] of jobEnvironments) {
		// GitHub validates job env before it assigns a runner. Runner-bound paths
		// must be resolved by a step, where the runner context is available.
		assert.doesNotMatch(environment, /\$\{\{[^}]*\brunner\./u);
	}
});

test('desktop preview restores Electron before the native protocol test shard', async () => {
	const tests = extractJob(await readWorkflow('desktop-preview.yml'), 'tests');
	assert.match(tests, /if: steps\.test-prerequisites\.outputs\.electron == 'true'/u);
	assert.match(tests, /run: \|\s+if \[ ! -x node_modules\/electron\/dist\/electron \]; then/u);
	assert.match(tests, /test -x node_modules\/electron\/dist\/electron/u);
	assert.ok(tests.indexOf('node --import ./scripts/ci-github-release-fetch.mjs node_modules/electron/install.js')
		< tests.indexOf('run: xvfb-run --auto-servernum npm run test --'));
});

test('desktop preview leaves browser testing and combined coverage to Quality', async () => {
	const [preview, quality] = await Promise.all([
		readWorkflow('desktop-preview.yml'), readWorkflow('quality-suites.yml'),
	]);
	for (const jobName of ['browser', 'firefox', 'coverage']) {
		assert.ok(extractJob(quality, jobName).length > 0, `${jobName} remains in Quality`);
		assert.doesNotMatch(preview, new RegExp(`^  ${jobName}:`, 'mu'));
	}
	const chromiumFixtureSetup = /^ {8}run: node node_modules\/playwright-core\/cli\.js install --with-deps --only-shell chromium$/mu;
	assert.match(extractJob(preview, 'tests'), chromiumFixtureSetup);
	assert.doesNotMatch(preview.replace(chromiumFixtureSetup, ''), /test:browser|playwright|verified-firefox|SCAPE_BUILD_SOURCE_MAPS/u);
	assert.deepEqual([...npmScriptsRunBy(preview)].filter(script => script.startsWith('coverage:') || script === 'test:shard'), [],
		'coverage commands belong to Quality; collect-coverage: false only disables fixture coverage');
	assert.doesNotMatch(preview, /coverage-shard-|verified-(?:framescaper-)?site-|checked-soundscaper-handbook/u);
	assert.match(extractJob(preview, 'tests'), /npm run test -- --\$TEST_SHARD_KIND=\$\{\{ matrix\.shard \}\} --require-linux-native/u);
	assert.match(extractJob(quality, 'coverage'), /npm run coverage:check/u);

	const jobs = new Set([...preview.matchAll(/^ {2}([a-z][a-z0-9-]*):$/gmu)].map(match => match[1]));
	for (const [, dependencies] of preview.matchAll(/^ {4}needs: (.+)$/gmu)) {
		for (const dependency of dependencies.replaceAll('[', '').replaceAll(']', '').split(/, */u)) {
			assert.ok(jobs.has(dependency), `missing prerequisite ${dependency}`);
		}
	}
	for (const jobName of ['package', 'package-linux']) {
		assert.match(extractJob(preview, jobName), /needs: \[quality, tests(?:,|\])/u);
	}
});

test('desktop preview packages and tests Soundscaper alone', async () => {
	const preview = await readWorkflow('desktop-preview.yml');
	const header = preview.slice(0, preview.indexOf('\njobs:\n'));
	assert.match(header, /schedule:\s+(?:#.*\n\s+)*- cron:/u);
	assert.match(header, /push:\s+tags:[\s\S]*Soundscaper-rc/u);
	assert.doesNotMatch(header, /Framescaper-|motionscaper-v|nightly_tests_targets:/u);
	const tests = extractJob(preview, 'tests');
	assert.match(tests, /shard: \[soundscaper\]/u);
	assert.match(tests, /--node-\$TEST_SHARD_KIND=\$\{\{ matrix\.shard \}\}/u);
	assert.match(extractJob(preview, 'package'), /publish-assistance-runtime-assets\.mjs --verify/u);
	assert.match(extractJob(preview, 'package'), /stage-desktop-test-runtime-snapshot\.mjs/u);
	assert.doesNotMatch(preview, /R2_MODELS_|publish-assistance-runtime-handoff/u);
	const update = await readWorkflow('update-ai-assets.yml');
	assert.match(update, /on:\s+workflow_dispatch:/u);
	assert.doesNotMatch(update, /^\s+(?:push|schedule|workflow_run):/mu);
	assert.match(extractJob(update, 'publish'), /uses: mindscaper-org\/common\/\.github\/workflows\/update-ai-assets\.yml@[a-f\d]{40}/u);
});

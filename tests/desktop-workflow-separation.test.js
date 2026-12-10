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
	for (const jobName of ['publish-assistance-runtime-handoff', 'package', 'soundscaper-project-library-lease-matrix']) {
		assert.match(extractJob(preview, jobName), /needs: \[quality, tests(?:,|\])/u);
	}
});

test('desktop distribution and automated test artifacts have separate workflow entry points', async () => {
	const preview = await readWorkflow('desktop-preview.yml');
	const tested = await readWorkflow('desktop-nightly-tests.yml');
	const previewHeader = preview.slice(0, preview.indexOf('\njobs:\n'));
	const testedHeader = tested.slice(0, tested.indexOf('\njobs:\n'));

	assert.match(previewHeader, /^name: Desktop preview and nightly$/mu);
	assert.match(previewHeader, /schedule:\s+(?:#.*\n\s+)*- cron:/u);
	assert.match(previewHeader, /push:\s+tags:/u);
	assert.match(previewHeader, /workflow_dispatch:/u);
	assert.doesNotMatch(previewHeader, /workflow_run:|artifact_variant:|nightly_tests_targets:/u);
	const tests = extractJob(preview, 'tests');
	assert.match(tests, /fromJSON\(github\.event_name == 'schedule' && '\["common-1","common-2","soundscaper"\]'/u);
	assert.match(tests, /TEST_SHARD_KIND: \$\{\{ github\.event_name == 'schedule' && 'shard' \|\| 'module-shard'/u);
	assert.match(tests, /--node-\$TEST_SHARD_KIND=\$\{\{ matrix\.shard \}\}/u);
	assert.match(extractJob(preview, 'lightscaper-internal-desktop'), /if: github\.event_name == 'workflow_dispatch'/u);
	assert.match(extractJob(preview, 'soundscaper-project-library-lease-matrix'), /if: .*github\.event_name != 'schedule'/u);
	for (const job of ['package', 'release-inventory', 'soundscaper-project-library-lease-matrix']) {
		assert.ok(extractJob(preview, job).length > 0, `${job} belongs to desktop distribution`);
	}
	for (const job of ['nightly-test-targets', 'verify-assistance-runtime-handoff', 'package-with-tests']) {
		assert.doesNotMatch(preview, new RegExp(`^  ${job}:`, 'mu'));
	}

	assert.match(testedHeader, /^name: Desktop test artifacts \(internal\)$/mu);
	assert.doesNotMatch(testedHeader, /push:/u);
	assert.match(testedHeader, /workflow_dispatch:\s+inputs:\s+nightly_tests_targets:/u);
	assert.doesNotMatch(testedHeader, /workflow_run:|schedule:|push:\s+tags:|artifact_variant:/u);
	for (const job of ['nightly-test-targets', 'package-with-tests']) {
		assert.ok(extractJob(tested, job).length > 0, `${job} belongs to automated tests`);
	}
	assert.doesNotMatch(tested, /^ {2}verify-assistance-runtime-handoff:/mu);
	for (const job of ['quality', 'tests', 'coverage', 'browser', 'firefox']) {
		assert.doesNotMatch(tested, new RegExp(`^  ${job}:`, 'mu'));
	}
	for (const job of ['package', 'release-inventory', 'soundscaper-project-library-lease-matrix']) {
		assert.doesNotMatch(tested, new RegExp(`^  ${job}:`, 'mu'));
	}
	assert.match(testedHeader, /cancel-in-progress: false/u);
	assert.match(extractJob(tested, 'package-with-tests'), /stage-desktop-test-runtime-snapshot\.mjs/u);
	assert.doesNotMatch(tested, /desktop:publish:assistance-runtimes|R2_MODELS_|desktop-prepare\.mjs/u);
	assert.doesNotMatch(extractJob(tested, 'package-with-tests'),
		/desktop:publish:assistance-runtimes|R2_MODELS_/u);
	const stable = await readWorkflow('soundscaper-stable-1.yml');
	const assetUpdate = await readWorkflow('update-ai-assets.yml');
	for (const [name, workflow] of [['desktop preview', preview], ['stable release', stable]]) {
		assert.match(workflow, /publish-assistance-runtime-assets\.mjs --verify/u, `${name} must verify published AI archives`);
	}
	assert.match(extractJob(preview, 'publish-assistance-runtime-handoff'),
		/scripts\/publish-assistance-runtime-handoff\.ts/u);
	assert.doesNotMatch(extractJob(preview, 'package'), /R2_MODELS_ACCESS_KEY_ID/u);
	assert.doesNotMatch(stable, /desktop:publish:assistance-runtimes|R2_MODELS_ACCESS_KEY_ID/u,
		'stable release must leave AI runtime publication to Update AI assets');
	assert.match(assetUpdate, /desktop:publish:assistance-runtimes/u);
});

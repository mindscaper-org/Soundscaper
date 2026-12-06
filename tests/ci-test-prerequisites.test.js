/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { interchangeRequiredForTests, nativePrerequisitesForTests, selectedBrowserTestFiles } from '../scripts/ci-test-prerequisites.mjs';
import { extractJob, readWorkflow } from './helpers/workflow-jobs.js';

function fixture(context) {
	const root = mkdtempSync(join(tmpdir(), 'soundscaper-prerequisite-selection-'));
	context.after(() => rmSync(root, { recursive: true, force: true }));
	for (const [file, source] of [
		['tests/browser/reader.spec.js', "import '../helpers/nested-reader.ts';"],
		['tests/browser/ordinary.spec.js', "import '../../src/ordinary.ts';"],
		['tests/helpers/nested-reader.ts', "export { read } from './interchange-reference.ts';"],
		['tests/helpers/interchange-reference.ts', 'export const read = true;'],
		['tests/audio-editor-dawproject-reference-conformance.test.ts', 'export const validatesPublishedSchemas = true;'],
		['tests/desktop-payload-manifests-exist.test.ts', 'export const validatesPayloadAssets = true;'],
		['src/ordinary.ts', 'export const ordinary = true;'],
	]) {
		mkdirSync(dirname(join(root, file)), { recursive: true });
		writeFileSync(join(root, file), source);
	}
	return root;
}

test('selected dependency closures require interchange readers only on their actual consuming selection', context => {
	const root = fixture(context);
	assert.equal(interchangeRequiredForTests(root, [join(root, 'tests/browser/ordinary.spec.js')]), false);
	assert.equal(interchangeRequiredForTests(root, [join(root, 'tests/browser/reader.spec.js')]), true);
	assert.equal(interchangeRequiredForTests(root, [join(root, 'tests/audio-editor-dawproject-reference-conformance.test.ts')]), true);
	assert.equal(interchangeRequiredForTests(root, []), false);
});

test('desktop payload manifest checks require interchange assets only when selected', context => {
	const root = fixture(context);
	const ordinary = join(root, 'tests/browser/ordinary.spec.js');
	const manifest = join(root, 'tests/desktop-payload-manifests-exist.test.ts');
	assert.equal(interchangeRequiredForTests(root, [ordinary]), false);
	assert.equal(interchangeRequiredForTests(root, [manifest]), true);
	assert.equal(interchangeRequiredForTests(root, [ordinary, manifest]), true);
});

test('AAF reference consumers require interchange provisioning through their helper closure', () => {
	const root = fileURLToPath(new URL('../', import.meta.url));
	assert.equal(interchangeRequiredForTests(root, [join(root, 'tests/audio-editor-aaf-import-service.test.ts')]), true);
});

test('Playwright prerequisite discovery uses only selected specs, including nested suites', context => {
	const root = fixture(context);
	const report = { config: { rootDir: join(root, 'tests/browser') }, errors: [], suites: [
		{ file: 'ordinary.spec.js', specs: [{ file: 'ordinary.spec.js', tests: [{ projectName: 'chromium' }] }] },
		{ file: 'reader.spec.js', specs: [], suites: [{ specs: [{ file: 'reader.spec.js', tests: [{ projectName: 'chromium' }] }] }] },
		{ file: 'unselected.spec.js', specs: [{ file: 'unselected.spec.js', tests: [] }] },
	] };
	assert.deepEqual(selectedBrowserTestFiles(report), ['ordinary.spec.js', 'reader.spec.js'].map(file => join(root, 'tests/browser', file)));
	assert.throws(() => selectedBrowserTestFiles({ ...report, errors: [{ message: 'reader collection failed' }] }), /collection failed/u);
});

test('native prerequisites follow selected helper dependencies rather than execution slot names', context => {
	const root = fixture(context);
	const ordinary = join(root, 'tests/browser/ordinary.spec.js');
	assert.deepEqual(nativePrerequisitesForTests(root, [ordinary]), { boost: false, electron: false, desktop_runtime: false, chromium: false, wbplus: false, lightscaper_raw: false });
	writeFileSync(join(root, 'tests/helpers/native.js'), "import 'electron'; export { run } from '../../src/framescaper/native.ts';");
	writeFileSync(join(root, 'tests/native.test.js'), "import './helpers/native.js';");
	assert.deepEqual(nativePrerequisitesForTests(root, [join(root, 'tests/native.test.js')]), { boost: true, electron: true, desktop_runtime: false, chromium: false, wbplus: false, lightscaper_raw: false });
});

test('only selected RAW fixture consumers provision the Lightscaper payload', () => {
	const root = fileURLToPath(new URL('../', import.meta.url));
	for (const path of ['tests/browser/lightscaper-native-proxy-current.spec.js', 'tests/lightscaper-raw-import-current.test.ts']) {
		assert.equal(nativePrerequisitesForTests(root, [join(root, path)]).lightscaper_raw, true, path);
	}
	assert.equal(nativePrerequisitesForTests(root, [join(root, 'tests/browser/motionscaper-shell.spec.js')]).lightscaper_raw, false);
});

test('selecting the WebGL pixelation Node regression requires headless Chromium', () => {
	const root = fileURLToPath(new URL('../', import.meta.url));
	const pixelation = join(root, 'tests/audio-editor-more50-pixelate.test.ts');
	assert.equal(nativePrerequisitesForTests(root, [pixelation]).chromium, true);
	assert.equal(nativePrerequisitesForTests(root, []).chromium, false);
});

test('only the selected AMR-WB+ integration test requires a release binary', () => {
	const root = fileURLToPath(new URL('../', import.meta.url));
	const integration = join(root, 'tests/desktop-wbplus-core-runtime.test.ts');
	assert.equal(nativePrerequisitesForTests(root, [integration]).wbplus, true);
	assert.equal(nativePrerequisitesForTests(root, [join(root, 'tests/wbplusrust-release-fetch.test.js')]).wbplus, false);
});

for (const workflowName of ['quality-suites.yml', 'desktop-preview.yml', 'soundscaper-stable-1.yml']) {
	test(`${workflowName} provides headless Chromium for the selected Node tests that launch it`, async () => {
		const job = extractJob(await readWorkflow(workflowName), 'tests');
		const selection = job.indexOf('id: test-prerequisites');
		const provision = job.indexOf('run: node node_modules/playwright-core/cli.js install --with-deps --only-shell chromium');
		assert.ok(selection >= 0 && provision > selection && job.indexOf('run: xvfb-run') > provision);
		const step = job.slice(0, provision).split(/\n {6}- /u).at(-1);
		assert.match(step ?? '', /if: steps\.test-prerequisites\.outputs\.chromium == 'true'/u);
	});
	test(`${workflowName} runs the selected AMR-WB+ integration test using the pinned binary`, async () => {
		const job = extractJob(await readWorkflow(workflowName), 'tests');
		const provision = job.indexOf("if: steps.test-prerequisites.outputs.wbplus == 'true'");
		assert.ok(provision > job.indexOf('id: test-prerequisites') && provision < job.indexOf('run: xvfb-run'));
		assert.match(job.slice(provision), /npm run --silent fetch:amr-wbplus/u);
		assert.match(job.slice(provision), /SCAPE_TEST_WBPLUS_RUST=.*>> "\$GITHUB_ENV"/u);
	});
}

test('production parity discovery needs no downloaded build assets in any browser project', context => {
	const root = fileURLToPath(new URL('../', import.meta.url));
	const spec = 'tests/browser/audio-editor-m4-production-parity.spec.js';
	const result = spawnSync(process.execPath, [
		join(root, 'node_modules/@playwright/test/cli.js'), 'test', spec, '--list', '--reporter=json',
		'--project=chromium', '--project=firefox', '--project=webkit',
	], {
		cwd: root, encoding: 'utf8', timeout: 60_000, maxBuffer: 4 * 1024 ** 2,
		env: { ...process.env, SCAPE_BROWSER_PRODUCTS_PREPARED: '1',
			SCAPE_BROWSER_PRODUCT_FIXTURE_ROOT: fixture(context), SOUNDSCAPER_M4_PRODUCTION_PARITY: '1' },
	});
	assert.ifError(result.error);
	assert.equal(result.status, 0, result.stderr || result.stdout);
	const report = JSON.parse(result.stdout);
	assert.deepEqual(selectedBrowserTestFiles(report), [join(root, spec)]);
	const projects = report.suites.flatMap(suite => suite.specs.flatMap(spec => spec.tests.map(test => test.projectName)));
	assert.deepEqual(projects.sort(), ['chromium', 'firefox', 'webkit']);
});

#!/usr/bin/env node
/* SPDX-License-Identifier: AGPL-3.0-only */

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { collectTestDependencies } from './lib/node-test-bootstrap.mjs';
import { classifyNodeTestFiles, NODE_TEST_SHARD_IDS, parseNodeTestSelection, selectNodeTestFiles } from './lib/node-test-shards.mjs';
import { needsDesktopRuntimeTestFixture } from './lib/node-test-desktop-runtime-fixture.ts';

const INTERCHANGE_READERS = [
	'tests/helpers/aaf-reference.ts',
	'tests/helpers/interchange-reference.ts',
	'tests/helpers/interchange-top-clip.ts',
	'tests/audio-editor-dawproject-reference-conformance.test.ts',
	'tests/desktop-payload-manifests-exist.test.ts',
];

export function interchangeRequiredForTests(repositoryRoot, files) {
	const dependencies = collectTestDependencies(repositoryRoot, files, { testHelpersOnly: true });
	return INTERCHANGE_READERS.some(file => dependencies.has(resolve(repositoryRoot, file)));
}

export function selectedBrowserTestFiles(report) {
	if (report.errors?.length) throw new Error(`Playwright test collection failed: ${JSON.stringify(report.errors)}`);
	if (typeof report.config?.rootDir !== 'string') throw new Error('Playwright test collection has no test root.');
	const files = new Set();
	const visit = suite => {
		for (const spec of suite.specs ?? []) {
			if (spec.tests?.length) files.add(resolve(report.config.rootDir, spec.file ?? suite.file));
		}
		for (const child of suite.suites ?? []) visit(child);
	};
	for (const suite of report.suites ?? []) visit(suite);
	return [...files].sort();
}

export function nativePrerequisitesForTests(repositoryRoot, files) {
	// Retain the existing native target admission, but apply it to the actual
	// scheduled files rather than assuming a physical slot owns that product.
	const dependencies = collectTestDependencies(repositoryRoot, files, { testHelpersOnly: true });
	const sources = [...dependencies].map(file => readFileSync(file, 'utf8'));
	return {
		boost: classifyNodeTestFiles(repositoryRoot, files).get('framescaper').length > 0,
		electron: sources.some(source => /electron/iu.test(source)),
		desktop_runtime: needsDesktopRuntimeTestFixture(files),
		chromium: dependencies.has(resolve(repositoryRoot, 'tests/audio-editor-more50-pixelate.test.ts')),
		wbplus: dependencies.has(resolve(repositoryRoot, 'tests/desktop-wbplus-core-runtime.test.ts')),
		lightscaper_raw: sources.some(source => /D60\.CRW|lightscaper-raw-fixtures/u.test(source)),
	};
}

async function selectedFiles(repositoryRoot, argv) {
	const moduleShard = argv.find(argument => argument.startsWith('--node-module-shard='));
	if (moduleShard !== undefined) {
		if (argv.length !== 1) throw new Error('Module prerequisite selection accepts only --node-module-shard.');
		const { parseModuleNodeSelection, selectModuleNodeFiles } = await import('./lib/module-test-selection.ts');
		const plan = process.env.SCAPE_MODULE_PLAN
			? (await import('./lib/check-module-repository.ts')).readModuleExecutionPlan(repositoryRoot, process.env.SCAPE_MODULE_PLAN) : null;
		const slots = plan ? (await import('./lib/quality-execution.ts')).qualityExecution(plan).node : NODE_TEST_SHARD_IDS;
		const options = parseModuleNodeSelection([moduleShard.replace('--node-module-shard=', '--module-shard=')], slots);
		return selectModuleNodeFiles(repositoryRoot, options, slots, plan ? new Set(plan.nodeTests) : undefined).files;
	}
	const node = argv.find(argument => argument.startsWith('--node-shard='));
	if (node !== undefined) {
		if (argv.length !== 1) throw new Error('Node prerequisite selection accepts only --node-shard.');
		return selectNodeTestFiles(repositoryRoot, parseNodeTestSelection([node.replace('--node-shard=', '--shard=')]));
	}
	const project = argv.find(argument => argument.startsWith('--project='))?.slice('--project='.length);
	const shard = argv.find(argument => argument.startsWith('--shard='))?.slice('--shard='.length);
	const parts = /^(\d+)\/(\d+)$/u.exec(shard ?? '');
	if (argv.length !== 2 || !['chromium', 'webkit', 'firefox'].includes(project)
		|| !parts || Number(parts[1]) < 1 || Number(parts[1]) > Number(parts[2])) {
		throw new Error('Browser prerequisite selection requires --project and a valid --shard=index/total.');
	}
	// The child owns a two-minute Playwright collection deadline, followed by
	// repository suite inventory and partitioning. Allow both phases to settle.
	const result = spawnSync(process.execPath, [
		resolve(repositoryRoot, 'scripts/run-module-browser-tests.ts'), '--list', '--reporter=json',
		`--project=${project}`, `--suite-shard=${shard}`,
	], { cwd: repositoryRoot, encoding: 'utf8', maxBuffer: 32 * 1024 ** 2, timeout: 180_000 });
	if (result.error) throw result.error;
	if (result.status !== 0) throw new Error(`Playwright prerequisite collection failed: ${result.stderr || result.stdout}`);
	return selectedBrowserTestFiles(JSON.parse(result.stdout));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
	const repositoryRoot = resolve(import.meta.dirname, '..');
	const files = await selectedFiles(repositoryRoot, process.argv.slice(2));
	const values = { interchange: interchangeRequiredForTests(repositoryRoot, files), ...nativePrerequisitesForTests(repositoryRoot, files) };
	for (const [key, value] of Object.entries(values)) console.log(`${key}=${String(value)}`);
}

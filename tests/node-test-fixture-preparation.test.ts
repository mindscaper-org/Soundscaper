/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

import { waitFor } from './helpers/async-test-control.ts';

const OPENFX_ENV = 'SCAPE_NODE_TEST_OPENFX_FIXTURE';
const DESKTOP_ENV = 'SCAPE_NODE_TEST_DESKTOP_RUNTIME_FIXTURE';
const NATIVE_ENV = 'SCAPE_NODE_TEST_NATIVE_FIXTURE';
const CONTROL_ENV = 'SCAPE_FAKE_NODE_FIXTURE_CONTROL';
const MODE_ENV = 'SCAPE_FAKE_NODE_FIXTURE_MODE';

interface PreparationRecord {
	readonly pid: number;
	readonly directory: string;
}

const CONTROL_SOURCE = String.raw`
import assert from 'node:assert/strict';
import { access, appendFile, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const control = process.env.SCAPE_FAKE_NODE_FIXTURE_CONTROL;
const mode = process.env.SCAPE_FAKE_NODE_FIXTURE_MODE;
const failedLabel = mode === 'failure' ? 'openfx' : mode === 'desktop-failure' ? 'desktop' : null;
async function until(predicate) {
	const deadline = Date.now() + 5_000;
	while (!await predicate()) {
		if (Date.now() > deadline) throw new Error('Fake fixture rendezvous timed out.');
		await pause(5);
	}
}
async function exists(path) {
	try { await access(path); return true; }
	catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
function running(pid) {
	try { process.kill(pid, 0); return true; }
	catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}
export async function prepare(label, directory) {
	assert.equal(process.env.SCAPE_NODE_TEST_OPENFX_FIXTURE, undefined);
	assert.equal(process.env.SCAPE_NODE_TEST_DESKTOP_RUNTIME_FIXTURE, undefined);
	assert.equal(process.env.SCAPE_NODE_TEST_NATIVE_FIXTURE, undefined);
	if (label === 'desktop') await appendFile(join(control, 'desktop.compilations'), 'compiled\n');
	const started = join(control, label + '.started');
	await writeFile(started + '.tmp', JSON.stringify({ pid: process.pid, directory }));
	await rename(started + '.tmp', started);
	const sibling = label === 'openfx' ? 'desktop' : 'openfx';
	await until(() => exists(join(control, sibling + '.started')));
	if (label === failedLabel) {
		await writeFile(join(control, label + '.finished'), 'failed');
		process.exitCode = 1;
		return;
	}
	if (failedLabel !== null) {
		await until(() => exists(join(control, failedLabel + '.started')));
		const other = JSON.parse(await readFile(join(control, failedLabel + '.started'), 'utf8'));
		await until(() => !running(other.pid));
		// The first compiler has exited; neither fixture may be removed yet.
		await access(directory);
		await access(other.directory);
		await writeFile(join(control, label + '.held'), 'all directories survive');
		await until(() => exists(join(control, label + '.release')));
	}
	await writeFile(join(directory, 'ready'), label);
	await writeFile(join(control, label + '.finished'), 'ready');
}
`;

async function record(control: string, label: string): Promise<PreparationRecord> {
	const value: unknown = JSON.parse(await readFile(join(control, `${label}.started`), 'utf8'));
	assert.ok(value && typeof value === 'object' && 'pid' in value && typeof value.pid === 'number'
		&& 'directory' in value && typeof value.directory === 'string');
	return { pid: value.pid, directory: value.directory };
}

async function exists(path: string): Promise<boolean> {
	try { await readFile(path); return true; }
	catch (error) {
		if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
		throw error;
	}
}

async function fixture(context: test.TestContext, mode: 'success' | 'failure' | 'desktop-failure', external: boolean | 'incompatible' | 'corrupt' = false, privateCoverage = false, useLoaders = true) {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-fixture-runner-test-'));
	let runnerChild: ChildProcess | undefined = undefined;
	let completion: Promise<{ code: number | null; signal: NodeJS.Signals | null }> | undefined = undefined;
	context.after(async () => {
		if (runnerChild) {
			await Promise.all(['openfx', 'desktop', 'native'].map(label => writeFile(join(root, label + '.release'), 'cleanup release')));
			if (running(runnerChild)) runnerChild.kill();
			await completion?.catch(() => undefined);
		}
		for (const label of ['openfx', 'desktop', 'native']) {
			if (await exists(join(root, `${label}.started`))) {
				await rm((await record(root, label)).directory, { recursive: true, force: true });
			}
		}
		await rm(root, { recursive: true, force: true });
	});
	await Promise.all(['scripts/lib', 'tests', 'node_modules/tsx'].map(directory =>
		mkdir(join(root, directory), { recursive: true })));
	const runner = await readFile(new URL('../scripts/run-node-tests.mjs', import.meta.url), 'utf8');
	await Promise.all([
		writeFile(join(root, 'package.json'), '{"type":"module"}'),
		writeFile(join(root, 'scripts/run-node-tests.mjs'), runner),
		writeFile(join(root, 'scripts/node-style-asset-loader.mjs'), 'export {};'),
		writeFile(join(root, 'scripts/coverage-umask-control.mjs'), 'process.umask(0o002);'),
		writeFile(join(root, 'node_modules/tsx/package.json'), '{"type":"module","exports":"./index.mjs"}'),
		writeFile(join(root, 'node_modules/tsx/index.mjs'), 'export {};'),
		writeFile(join(root, 'scripts/lib/fixture-control.mjs'), CONTROL_SOURCE),
		writeFile(join(root, 'scripts/lib/e2e-coverage-layer-policy.mjs'), 'export const COVERAGE_TEST_LAYERS = { sources: [] };'),
		writeFile(join(root, 'scripts/lib/qualified-node-artifacts.ts'), [
			'export const QUALIFIED_NODE_MANIFEST_ENV = "SCAPE_QUALIFIED_NODE_MANIFEST";',
			'export const QUALIFIED_NODE_OUTPUT_ENV = "SCAPE_QUALIFIED_NODE_OUTPUT";',
			'export const QUALIFIED_NODE_TESTS_ENV = "SCAPE_QUALIFIED_NODE_TESTS";',
			privateCoverage
				? 'export const prepareQualifiedNodeArtifacts = () => null;'
				: 'export const prepareQualifiedNodeArtifacts = () => { throw new Error("A non-coverage run must not prepare qualified artifacts."); };',
		].join('\n')),
		writeFile(join(root, 'scripts/lib/node-test-bootstrap.mjs'),
			`export const partitionNodeTestBootstrapBatches = (_root, files) => [{ files, useLoaders: ${String(useLoaders)} }];`),
		writeFile(join(root, 'scripts/lib/node-test-shards.mjs'), [
			"import { join } from 'node:path';",
			'export const NODE_TEST_SHARD_IDS = ["common-1", "common-2", "framescaper", "soundscaper"];',
			'export const describeNodeTestSelection = () => "fixture tests";',
			'export const parseNodeTestSelection = () => ({ shard: null });',
			'export const partitionNodeTestExecutionBatches = files => [files];',
			'export const selectNodeTestFiles = root => [join(root, "tests/consumer.test.mjs")];',
		].join('\n')),
		writeFile(join(root, 'scripts/lib/required-linux-native-tests.mjs'), [
			'export const assertRequiredLinuxNativeTestHost = () => undefined;',
			'export const REQUIRED_LINUX_NATIVE_SKIP_REPORT_ENV = "SCAPE_FAKE_NATIVE_SKIPS";',
			'export const requiredLinuxNativeSkipError = () => null;',
		].join('\n')),
		writeFile(join(root, 'scripts/lib/node-test-openfx-fixture.ts'), [
			`export const OPENFX_TEST_FIXTURE_ENV = '${OPENFX_ENV}';`,
			'export const openFxTestFixtureArtifacts = () => ["plugin", "runtime"];',
		].join('\n')),
		writeFile(join(root, 'scripts/lib/node-native-test-fixtures.ts'), `export const NATIVE_TEST_FIXTURE_ENV = '${NATIVE_ENV}';`),
		writeFile(join(root, 'scripts/lib/node-native-test-fixture-recipes.ts'), 'export const selectedNativeTestFixtures = () => ["media-contract"];'),
		writeFile(join(root, 'scripts/prepare-node-native-test-fixtures.mjs'), [
			"import { prepare } from './lib/fixture-control.mjs';",
			'await prepare("native", process.argv[3]);',
		].join('\n')),
		writeFile(join(root, 'scripts/lib/node-test-desktop-runtime-fixture.ts'), [
			"import { basename } from 'node:path';",
			"import { prepare } from './fixture-control.mjs';",
			`export const DESKTOP_RUNTIME_TEST_FIXTURE_ENV = '${DESKTOP_ENV}';`,
			'export const needsDesktopRuntimeTestFixture = () => true;',
			'if (basename(process.argv[1]) === "node-test-desktop-runtime-fixture.ts") {',
			'\tawait prepare("desktop", process.argv[3]);',
			'}',
		].join('\n')),
		writeFile(join(root, 'scripts/lib/node-test-desktop-runtime-artifact.ts'), [
			"import assert from 'node:assert/strict';",
			"import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';",
			"import { join } from 'node:path';",
			'export class DesktopRuntimeFixtureCompatibilityError extends Error {}',
			'export const validateDesktopRuntimeTestArtifact = ({ repositoryRoot, fixtureRoot }) => {',
			'\tappendFileSync(join(repositoryRoot, "artifact-attempts"), "checked\\n");',
			'\tassert.equal(repositoryRoot, process.env.SCAPE_FAKE_NODE_FIXTURE_CONTROL);',
			'\tassert.equal(readFileSync(join(fixtureRoot, "ready"), "utf8"), "desktop");',
			'\tif (readFileSync(join(fixtureRoot, "producer-image"), "utf8") !== process.env.ImageVersion) throw new DesktopRuntimeFixtureCompatibilityError("runner image differs");',
			'\twriteFileSync(join(repositoryRoot, "artifact-validated"), fixtureRoot);',
			'};',
		].join('\n')),
		writeFile(join(root, 'scripts/prepare-node-openfx-test-fixture.mjs'), [
			"import { prepare } from './lib/fixture-control.mjs';",
			'await prepare("openfx", process.argv[3]);',
		].join('\n')),
		writeFile(join(root, 'tests/consumer.test.mjs'), [
			"import assert from 'node:assert/strict';",
			"import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';",
			"import { join } from 'node:path';",
			"import test from 'node:test';",
			'test("both freshly prepared fixtures reach the consumer", () => {',
			`\twriteFileSync(join(process.env.${CONTROL_ENV}, "consumer-arguments"), JSON.stringify(process.execArgv));`,
			`\tconst openfx = process.env.${OPENFX_ENV}, desktop = process.env.${DESKTOP_ENV}, native = process.env.${NATIVE_ENV};`,
			'\tassert.equal(readFileSync(join(openfx, "ready"), "utf8"), "openfx");',
			'\tassert.equal(readFileSync(join(desktop, "ready"), "utf8"), "desktop");',
			'\tassert.equal(readFileSync(join(native, "ready"), "utf8"), "native");',
			`\tif (${String(privateCoverage)}) {`,
			'\t\tassert.equal(process.umask(), 0o002, "the runner must not change the consumer umask");',
			'\t\tassert.equal(statSync(process.env.NODE_V8_COVERAGE).mode & 0o777, 0o700);',
			'\t\tassert.equal(existsSync(join(process.env.NODE_V8_COVERAGE, "stale-profile")), false);',
			'\t}',
			`\twriteFileSync(join(process.env.${CONTROL_ENV}, "consumer"), JSON.stringify({ openfx, desktop, native }));`,
			'});',
		].join('\n')),
	]);
	const environment: NodeJS.ProcessEnv = {
		...process.env, [CONTROL_ENV]: root, [MODE_ENV]: mode,
		ImageVersion: external === 'incompatible' || external === 'corrupt' ? '20261004.327.1' : '20261012.334.1',
		[OPENFX_ENV]: 'stale-openfx-fixture', [DESKTOP_ENV]: 'stale-desktop-fixture', [NATIVE_ENV]: 'stale-native-fixture',
	};
	delete environment.NODE_V8_COVERAGE;
	delete environment.NODE_TEST_CONTEXT;
	const externalRoot = join(root, 'downloaded');
	if (external) {
		await mkdir(externalRoot);
		await writeFile(join(externalRoot, 'ready'), external === 'corrupt' ? 'corrupt' : 'desktop');
		await writeFile(join(externalRoot, 'producer-image'), '20261012.334.1');
		if (external === true) await writeFile(join(root, 'desktop.started'), JSON.stringify({ pid: process.pid, directory: externalRoot }));
	}
	const coverageDirectory = join(root, 'coverage-raw');
	if (privateCoverage) {
		await mkdir(coverageDirectory, { mode: 0o700 });
		await writeFile(join(coverageDirectory, 'stale-profile'), 'previous owned allocation');
	}
	const child = spawn(process.execPath, [
		...privateCoverage ? ['--import', join(root, 'scripts/coverage-umask-control.mjs')] : [],
		join(root, 'scripts/run-node-tests.mjs'),
		...external ? [`--desktop-runtime-fixture=${externalRoot}`] : [],
		...privateCoverage ? [`--coverage-directory=${coverageDirectory}`] : [],
	], {
		cwd: root, env: environment, stdio: ['ignore', 'pipe', 'pipe'],
	});
	runnerChild = child;
	const output: string[] = [];
	child.stdout.setEncoding('utf8').on('data', (chunk: string) => { output.push(chunk); });
	child.stderr.setEncoding('utf8').on('data', (chunk: string) => { output.push(chunk); });
	const completed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
		child.once('error', reject);
		child.once('close', (code, signal) => { resolve({ code, signal }); });
	});
	completion = completed;
	void completed.catch(() => undefined);
	return { root, child, completed, output, externalRoot };
}

function running(child: ChildProcess): boolean {
	return child.exitCode === null && child.signalCode === null;
}

test('the Node runner overlaps fresh preparations and supplies both fixtures only after success', { timeout: 15_000 }, async context => {
	const run = await fixture(context, 'success');
	const result = await run.completed;
	assert.deepEqual(result, { code: 0, signal: null }, run.output.join(''));
	const [openfx, desktop, native] = await Promise.all(['openfx', 'desktop', 'native'].map(label => record(run.root, label)));
	const consumer: unknown = JSON.parse(await readFile(join(run.root, 'consumer'), 'utf8'));
	assert.deepEqual(consumer, { openfx: openfx.directory, desktop: desktop.directory, native: native.directory });
	const arguments_: unknown = JSON.parse(await readFile(join(run.root, 'consumer-arguments'), 'utf8'));
	assert.ok(Array.isArray(arguments_) && arguments_.includes('tsx') && arguments_.some(value => String(value).endsWith('node-style-asset-loader.mjs')));
	for (const prepared of [openfx, desktop, native]) {
		await assert.rejects(access(prepared.directory), { code: 'ENOENT' });
	}
});

test('a failed preparation waits for its sibling to close before removing both fixtures and prevents consumers', { timeout: 15_000 }, async context => {
	const run = await fixture(context, 'failure');
	try {
		await waitFor(() => exists(join(run.root, 'desktop.held')), 'the sibling retained after the failed preparer exited', {
			turns: 1_000, delayMs: 5,
		});
		assert.equal(running(run.child), true, 'the runner must still wait for the surviving compiler');
		assert.equal(await exists(join(run.root, 'consumer')), false);
	} finally {
		await Promise.all(['desktop', 'native'].map(label => writeFile(join(run.root, label + '.release'), 'finish sibling')));
	}
	const result = await run.completed;
	assert.deepEqual(result, { code: 1, signal: null }, run.output.join(''));
	assert.equal(await readFile(join(run.root, 'desktop.finished'), 'utf8'), 'ready');
	assert.equal(await exists(join(run.root, 'consumer')), false);
	for (const label of ['openfx', 'desktop', 'native']) {
		await assert.rejects(access((await record(run.root, label)).directory), { code: 'ENOENT' });
	}
});

test('an explicit workflow fixture is authenticated before reuse and survives runner cleanup', { timeout: 15_000 }, async context => {
	const run = await fixture(context, 'success', true);
	assert.deepEqual(await run.completed, { code: 0, signal: null }, run.output.join(''));
	const desktop = await record(run.root, 'desktop');
	assert.equal(await readFile(join(run.root, 'artifact-validated'), 'utf8'), desktop.directory);
	assert.equal(await readFile(join(desktop.directory, 'ready'), 'utf8'), 'desktop');
	for (const label of ['openfx', 'native']) await assert.rejects(access((await record(run.root, label)).directory), { code: 'ENOENT' });
});

test('a different runner image declines the borrowed artifact and compiles exactly one owned fresh runtime', { timeout: 15_000 }, async context => {
	const run = await fixture(context, 'success', 'incompatible');
	assert.deepEqual(await run.completed, { code: 0, signal: null }, run.output.join(''));
	const desktop = await record(run.root, 'desktop');
	assert.notEqual(desktop.directory, run.externalRoot);
	assert.equal(await readFile(join(run.root, 'desktop.compilations'), 'utf8'), 'compiled\n');
	assert.equal(await readFile(join(run.root, 'artifact-attempts'), 'utf8'), 'checked\n');
	const consumer: unknown = JSON.parse(await readFile(join(run.root, 'consumer'), 'utf8'));
	assert.ok(consumer && typeof consumer === 'object' && 'desktop' in consumer && consumer.desktop === desktop.directory);
	assert.equal(await readFile(join(run.externalRoot, 'ready'), 'utf8'), 'desktop');
	assert.equal(await exists(join(run.root, 'artifact-validated')), false);
	for (const label of ['openfx', 'desktop', 'native']) await assert.rejects(access((await record(run.root, label)).directory), { code: 'ENOENT' });
});

test('a failed fallback compile waits for siblings and leaves the borrowed artifact untouched', { timeout: 15_000 }, async context => {
	const run = await fixture(context, 'desktop-failure', 'incompatible');
	try {
		await waitFor(async () => await exists(join(run.root, 'openfx.held')) && await exists(join(run.root, 'native.held')), 'both sibling compilers retained after fallback failure', { turns: 1_000, delayMs: 5 });
		assert.equal(running(run.child), true);
		assert.equal(await exists(join(run.root, 'consumer')), false);
	} finally {
		await Promise.all(['openfx', 'native'].map(label => writeFile(join(run.root, label + '.release'), 'finish sibling')));
	}
	assert.deepEqual(await run.completed, { code: 1, signal: null }, run.output.join(''));
	assert.equal(await readFile(join(run.externalRoot, 'ready'), 'utf8'), 'desktop');
	assert.equal(await exists(join(run.root, 'consumer')), false);
	for (const label of ['openfx', 'desktop', 'native']) await assert.rejects(access((await record(run.root, label)).directory), { code: 'ENOENT' });
});

test('corrupt bytes remain fatal despite a different image and never start fallback preparation', { timeout: 15_000 }, async context => {
	const run = await fixture(context, 'success', 'corrupt');
	assert.deepEqual(await run.completed, { code: 1, signal: null }, run.output.join(''));
	for (const label of ['openfx', 'desktop', 'native']) assert.equal(await exists(join(run.root, label + '.started')), false);
	assert.equal(await exists(join(run.root, 'consumer')), false);
	assert.equal(await readFile(join(run.externalRoot, 'ready'), 'utf8'), 'corrupt');
});

test('coverage raw replacement stays private under a permissive inherited umask', {
	timeout: 15_000, skip: process.platform === 'win32' ? 'POSIX directory modes are required for this control' : false,
}, async context => {
	const run = await fixture(context, 'success', false, true);
	assert.deepEqual(await run.completed, { code: 0, signal: null }, run.output.join(''));
	const coverageDirectory = join(run.root, 'coverage-raw');
	assert.equal((await stat(coverageDirectory)).mode & 0o777, 0o700);
	await assert.rejects(access(join(coverageDirectory, 'stale-profile')), { code: 'ENOENT' });
	const profiles = (await readdir(coverageDirectory)).filter(name => /^coverage-.+\.json$/u.test(name));
	assert.ok(profiles.length > 0, 'actual consumers must finish writing native V8 profiles');
	let recordedConsumer = false;
	for (const name of profiles) {
		const profile: unknown = JSON.parse(await readFile(join(coverageDirectory, name), 'utf8'));
		assert.ok(profile && typeof profile === 'object' && 'result' in profile && Array.isArray(profile.result));
		recordedConsumer ||= profile.result.some((script: unknown) => script && typeof script === 'object'
			&& 'url' in script && script.url === pathToFileURL(join(run.root, 'tests/consumer.test.mjs')).href);
	}
	assert.equal(recordedConsumer, true, 'the real test consumer must occur in completed coverage');
});

test('a proven native batch omits both optional loader imports while retaining fixture preparation', { timeout: 15_000 }, async context => {
	const run = await fixture(context, 'success', false, false, false);
	assert.deepEqual(await run.completed, { code: 0, signal: null }, run.output.join(''));
	const arguments_: unknown = JSON.parse(await readFile(join(run.root, 'consumer-arguments'), 'utf8'));
	assert.ok(Array.isArray(arguments_));
	assert.equal(arguments_.includes('--import'), false);
	assert.equal(await exists(join(run.root, 'consumer')), true);
});

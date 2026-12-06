/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import {
	mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';

import {
	ELECTRON_HEADERS_CI_SOURCE,
	authenticateElectronHeadersTree,
	canonicalMacosSdkRoot,
	downloadPinnedElectronHeaders,
	resolveOsAudioCodecHostCiTarget,
	runOsAudioCodecHostCi,
} from '../scripts/lib/os-audio-codec-host-ci.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const { load: loadYaml } = createRequire(import.meta.url)('js-yaml');
const REDIRECT_URL =
	'https://artifacts.electronjs.org/headers/dist/v45.2.3/node-v45.2.3-headers.tar.gz';

test('CI accepts only the exact Electron 45.2.3 archive and extracted tree', async (context) => {
	assert.deepEqual(ELECTRON_HEADERS_CI_SOURCE, {
		version: '45.2.3',
		requestUrl: 'https://electronjs.org/headers/v45.2.3/node-v45.2.3-headers.tar.gz',
		redirectUrl: REDIRECT_URL,
		archive: {
			fileName: 'node-v45.2.3-headers.tar.gz', byteLength: 350_118,
			sha256: '5300f8e7965734f7cc1aec0c89ce8c0b68644129b858fb0a530ebbd9cd4a4284',
		},
		extractedTree: {
			algorithm: 'framescaper-portable-source-tree-sha256-v1', fileCount: 124,
			sha256: '77e7e4b05945c65f56dce70338dc2ab3e6c0ec78193ac8a51c51bd74a5eef1e6',
		},
	});
	const temporary = await mkdtemp(join(tmpdir(), 'soundscaper-codec-ci-auth-'));
	context.after(() => rm(temporary, { recursive: true, force: true }));
	const destination = join(temporary, ELECTRON_HEADERS_CI_SOURCE.archive.fileName);
	const wrong = Buffer.alloc(ELECTRON_HEADERS_CI_SOURCE.archive.byteLength);
	await assert.rejects(downloadPinnedElectronHeaders({
		destination,
		fetchImpl: async () => response(wrong, { url: 'https://electronjs.org/unreviewed-redirect' }),
	}), /URL and length/iu);
	await assert.rejects(downloadPinnedElectronHeaders({
		destination,
		fetchImpl: async () => response(wrong),
	}), /digest/iu);
	await assert.rejects(readFile(destination), /ENOENT/u,
		'unauthenticated partial downloads must be removed.');

	const tree = join(temporary, 'node_headers');
	await mkdir(join(tree, 'include/node'), { recursive: true });
	await writeFile(join(tree, 'include/node/node_api.h'), 'not the admitted tree\n');
	assert.throws(() => authenticateElectronHeadersTree(tree), /extracted tree/iu);
});

test('CI target resolution is target-native and excludes Linux and macOS x64', () => {
	assert.equal(resolveOsAudioCodecHostCiTarget({
		desktopPlatform: 'win', desktopArch: 'x64', runnerOs: 'Windows', runnerArch: 'X64',
	}), 'win-x64');
	assert.equal(resolveOsAudioCodecHostCiTarget({
		desktopPlatform: 'win', desktopArch: 'arm64', runnerOs: 'Windows', runnerArch: 'ARM64',
	}), 'win-arm64');
	assert.equal(resolveOsAudioCodecHostCiTarget({
		desktopPlatform: 'mac', desktopArch: 'arm64', runnerOs: 'macOS', runnerArch: 'ARM64',
	}), 'mac-arm64');
	for (const candidate of [
		{ desktopPlatform: 'mac', desktopArch: 'x64', runnerOs: 'macOS', runnerArch: 'X64' },
		{ desktopPlatform: 'linux', desktopArch: 'x64', runnerOs: 'Linux', runnerArch: 'X64' },
		{ desktopPlatform: 'linux', desktopArch: 'arm64', runnerOs: 'Linux', runnerArch: 'ARM64' },
		{ desktopPlatform: 'win', desktopArch: 'arm64', runnerOs: 'Windows', runnerArch: 'X64' },
	]) assert.throws(() => resolveOsAudioCodecHostCiTarget(candidate), /target-native/iu);
});

test('CI orchestration keeps all inputs and outputs in RUNNER_TEMP and publishes only a verified result', async (context) => {
	const runnerTemp = await mkdtemp(join(tmpdir(), 'soundscaper-codec-ci-runner-'));
	context.after(() => rm(runnerTemp, { recursive: true, force: true }));
	const githubEnvironmentPath = join(runnerTemp, 'github-env');
	await writeFile(githubEnvironmentPath, 'EXISTING=value\n');
	const calls = [];
	const result = await runOsAudioCodecHostCi({
		repositoryRoot: ROOT, runnerTemp, githubEnvironmentPath,
		desktopPlatform: 'win', desktopArch: 'arm64',
		runnerOs: 'Windows', runnerArch: 'ARM64',
	}, {
		async download({ destination }) {
			calls.push('download');
			await writeFile(destination, 'authenticated fixture', { flag: 'wx' });
		},
		async extract({ archivePath, extractionRoot, headersRoot }) {
			calls.push('extract');
			assert.equal(dirname(archivePath), dirname(extractionRoot));
			await mkdir(join(headersRoot, 'include/node'), { recursive: true });
			await writeFile(join(headersRoot, 'include/node/node_api.h'), 'fixture\n');
		},
		runBuild({ command, arguments: arguments_, plan }) {
			calls.push('build');
			assert.equal(command, process.execPath);
			assert.equal(arguments_.includes('--target=win-arm64'), true);
			assert.equal(arguments_.some((value) => value.startsWith('--macos-sdk=')), false);
			return writeFile(plan.resultPath, '{}\n', { flag: 'wx' });
		},
		async verifyResult({ resultPath, repositoryRoot, target }) {
			calls.push('verify');
			assert.equal(repositoryRoot, ROOT);
			assert.equal(target, 'win-arm64');
			assert.equal(String(await readFile(resultPath)), '{}\n');
		},
	});
	assert.deepEqual(calls, ['download', 'extract', 'build', 'verify']);
	assert.equal(result.target, 'win-arm64');
	assert.equal(result.workspace.startsWith(`${runnerTemp}${process.platform === 'win32' ? '\\' : '/'}`), true);
	assert.equal(result.resultPath.startsWith(result.workspace), true);
	assert.equal(String(await readFile(githubEnvironmentPath)), [
		'EXISTING=value',
		`SOUNDSCAPER_OS_AUDIO_CODEC_BUILD_RESULT=${result.resultPath}`,
		'SOUNDSCAPER_REQUIRE_OS_AUDIO_CODEC_NATIVE=true',
		'',
	].join('\n'));
});

test('macOS CI binds the canonical SDK and fixed ad-hoc seal before publishing the result', async (context) => {
	const runnerTemp = await mkdtemp(join(tmpdir(), 'soundscaper-codec-ci-mac-'));
	context.after(() => rm(runnerTemp, { recursive: true, force: true }));
	const githubEnvironmentPath = join(runnerTemp, 'github-env');
	const sdkPath = join(runnerTemp, 'MacOSX.sdk');
	await Promise.all([writeFile(githubEnvironmentPath, ''), mkdir(sdkPath)]);
	let buildArguments = null;
	await runOsAudioCodecHostCi({
		repositoryRoot: ROOT, runnerTemp, githubEnvironmentPath,
		desktopPlatform: 'mac', desktopArch: 'arm64', runnerOs: 'macOS', runnerArch: 'ARM64',
	}, {
		async download({ destination }) { await writeFile(destination, 'fixture', { flag: 'wx' }); },
		async extract({ headersRoot }) {
			await mkdir(join(headersRoot, 'include/node'), { recursive: true });
			await writeFile(join(headersRoot, 'include/node/node_api.h'), 'fixture\n');
		},
		resolveMacosSdk: async () => sdkPath,
		async runBuild({ arguments: arguments_, plan }) {
			buildArguments = arguments_;
			await writeFile(plan.resultPath, '{}\n', { flag: 'wx' });
		},
		verifyResult: async ({ repositoryRoot, target }) => {
			assert.equal(repositoryRoot, ROOT);
			assert.equal(target, 'mac-arm64');
		},
	});
	assert.ok(buildArguments);
	assert.equal(buildArguments.includes(`--macos-sdk=${sdkPath}`), true);
	assert.equal(buildArguments.some((value) => value.startsWith('--signing-identity=')), false);
	assert.equal(String(await readFile(githubEnvironmentPath)).includes(
		'SOUNDSCAPER_REQUIRE_OS_AUDIO_CODEC_NATIVE=true\n',
	), true);
});

test('CI refuses to append a handoff beyond the bounded GITHUB_ENV size', async (context) => {
	const runnerTemp = await mkdtemp(join(tmpdir(), 'soundscaper-codec-ci-env-limit-'));
	context.after(() => rm(runnerTemp, { recursive: true, force: true }));
	const githubEnvironmentPath = join(runnerTemp, 'github-env');
	await writeFile(githubEnvironmentPath, Buffer.alloc(1024 * 1024, 0x78));
	await assert.rejects(runOsAudioCodecHostCi({
		repositoryRoot: ROOT, runnerTemp, githubEnvironmentPath,
		desktopPlatform: 'win', desktopArch: 'x64', runnerOs: 'Windows', runnerArch: 'X64',
	}, {
		async download({ destination }) { await writeFile(destination, 'fixture', { flag: 'wx' }); },
		async extract({ headersRoot }) {
			await mkdir(join(headersRoot, 'include/node'), { recursive: true });
			await writeFile(join(headersRoot, 'include/node/node_api.h'), 'fixture\n');
		},
		async runBuild({ plan }) { await writeFile(plan.resultPath, '{}\n', { flag: 'wx' }); },
		verifyResult: async () => {},
	}), /handoff exceeds/iu);
	assert.equal((await readFile(githubEnvironmentPath)).byteLength, 1024 * 1024);
});

test('all OS-capable desktop staging paths build the codec host while Linux receives no payload', async () => {
	const [workflow, testedWorkflow, ciEntry] = await Promise.all([
		readFile(join(ROOT, '.github/workflows/desktop-preview.yml'), 'utf8'),
		readFile(join(ROOT, '.github/workflows/desktop-nightly-tests.yml'), 'utf8'),
		readFile(join(ROOT, 'scripts/ci-build-os-audio-codec-host.mjs'), 'utf8'),
	]);
	const previewProducerJob = jobSource(workflow, 'prepare-assistance-runtime-handoff', 'publish-assistance-runtime-handoff');
	assert.match(previewProducerJob, /windows-2025[\s\S]*windows-11-arm/u);
	assert.match(previewProducerJob, /uses: \.\/\.github\/workflows\/desktop-assistance-runtimes\.yml/u);
	const runtimeWorkflow = await readFile(join(ROOT, '.github/workflows/desktop-assistance-runtimes.yml'), 'utf8');
	assert.match(runtimeWorkflow, /run: node scripts\/prepare-assistance-runtimes\.mjs/u);
	assert.doesNotMatch(runtimeWorkflow, /scripts\/(?:ci-build-os-audio-codec-host|desktop-prepare)\.mjs/u);
	assert.doesNotMatch(previewProducerJob, /scripts\/(?:ci-build-os-audio-codec-host|desktop-prepare)\.mjs/u);
	const packageJob = jobSource(workflow, 'package', 'release-inventory');
	assert.match(packageJob,
		/if: matrix\.product == 'soundscaper' && matrix\.target\.platform != 'linux'[\s\S]*ci-build-os-audio-codec-host/u);
	const testsJob = jobSource(testedWorkflow, 'package-with-tests', null);
	assert.match(testsJob,
		/if: matrix\.target\.platform != 'linux'[\s\S]*ci-build-os-audio-codec-host/u);
	const leaseJob = jobSource(workflow, 'soundscaper-project-library-lease-matrix', null);
	assert.match(leaseJob,
		/if: matrix\.target\.platform != 'linux'[\s\S]*ci-build-os-audio-codec-host/u);
	for (const job of [packageJob, testsJob, leaseJob]) {
		assert.equal(job.match(/node scripts\/ci-build-os-audio-codec-host\.mjs/gu)?.length, 1);
		for (const argument of [
			'--desktop-platform=${{ matrix.target.platform }}',
			'--desktop-arch=${{ matrix.target.arch }}',
			'--runner-os=${{ runner.os }}',
			'--runner-arch=${{ runner.arch }}',
		]) assert.equal(job.match(new RegExp(escapeRegExp(argument), 'gu'))?.length, 1, argument);
	}
	assert.doesNotMatch(workflow + testedWorkflow, /mac-x64|SOUNDSCAPER_OS_AUDIO_CODEC_BUILD_RESULT:\s*[^$\n]/u);
	assert.doesNotMatch(ciEntry, /SIGNING_IDENTITY|certificate|notari/iu);
});

test('pull-request quality compiles every supported Windows and macOS native target', async () => {
	const workflow = await readFile(join(ROOT, '.github/workflows/quality-suites.yml'), 'utf8');
	const { jobs } = loadYaml(workflow);
	const compileJob = jobSource(workflow, 'native-platform-compile', 'tests');
	assertJobDependencies(jobs['native-platform-compile'], ['build', 'lint', 'typecheck', 'audits', 'tests', 'browser', 'firefox', 'browser-lightscaper-gpu']);
	assert.match(compileJob,
		/- runner: windows-2025\n\s+platform: win\n\s+arch: x64\n\s+node_arch: x64\n\s+cmake_arch: x64\n\s+native_target: win-x64/u);
	assert.match(compileJob,
		/- runner: windows-11-arm\n\s+platform: win\n\s+arch: arm64\n\s+node_arch: arm64\n\s+cmake_arch: ARM64\n\s+native_target: win-arm64/u);
	assert.match(compileJob,
		/- runner: macos-15\n\s+platform: mac\n\s+arch: arm64\n\s+node_arch: arm64\n\s+native_target: mac-arm64/u);
	assert.doesNotMatch(compileJob, /runner: ubuntu|platform: linux/u);
	assert.match(compileJob, /node scripts\/ci-build-os-audio-codec-host\.mjs/u);
	for (const argument of [
		'--desktop-platform=${{ matrix.target.platform }}',
		'--desktop-arch=${{ matrix.target.arch }}',
		'--runner-os=${{ runner.os }}',
		'--runner-arch=${{ runner.arch }}',
	]) assert.match(compileJob, new RegExp(escapeRegExp(argument), 'u'), argument);
	const windowsConfigure = stepSource(compileJob,
		'Configure the Windows isolation launcher', 'Configure the macOS isolation launcher');
	assert.match(windowsConfigure, /cmake -S native\/milestone-5-native-isolation-launcher/u);
	assert.match(windowsConfigure, /-A \$\{\{ matrix\.target\.cmake_arch \}\}/u);
	assert.match(windowsConfigure,
		/-DSOUNDSCAPER_NATIVE_TARGET=\$\{\{ matrix\.target\.native_target \}\}/u);
	const macosConfigure = stepSource(compileJob,
		'Configure the macOS isolation launcher', 'Compile the target-native isolation launcher');
	assert.match(macosConfigure, /-DCMAKE_OSX_ARCHITECTURES=arm64/u);
	assert.match(macosConfigure,
		/-DSOUNDSCAPER_NATIVE_TARGET=\$\{\{ matrix\.target\.native_target \}\}/u);

	assertJobDependencies(jobs.coverage, ['build', 'tests', 'native-platform-compile', 'browser', 'firefox', 'browser-lightscaper-gpu', 'lint', 'typecheck', 'audits']);
	assert.equal(jobs.coverage.if, "${{ !cancelled() && inputs.scope != 'static' }}", 'the aggregate must observe native failures even after dependencies fail');
	assert.ok(jobs.coverage.steps.some(({ run }) => run === 'node scripts/check-module-ci-results.mjs'),
		'the coverage gate must reject failed native prerequisites');
	assert.match(jobs['native-platform-compile'].if, /!cancelled\(\).*needs\.build\.outputs\.native == 'true'/u);
});

test('the macOS SDK alias resolves to the versioned directory it names', async (context) => {
	// xcrun reports .../SDKs/MacOSX.sdk, which Xcode ships as a symbolic alias for
	// the versioned SDK. Rejecting the alias outright failed the macOS codec build
	// on every runner before it configured anything.
	const temporary = await mkdtemp(join(tmpdir(), 'soundscaper-codec-ci-sdk-'));
	context.after(() => rm(temporary, { recursive: true, force: true }));
	const versioned = join(temporary, 'MacOSX15.5.sdk');
	const alias = join(temporary, 'MacOSX.sdk');
	await mkdir(versioned);
	await symlink(versioned, alias);

	assert.equal(await canonicalMacosSdkRoot(alias), await realpath(versioned));
	assert.equal(await canonicalMacosSdkRoot(versioned), await realpath(versioned));

	const file = join(temporary, 'MacOSX.txt');
	await writeFile(file, 'not an SDK\n');
	await assert.rejects(canonicalMacosSdkRoot(file), /canonical non-symbolic directory/iu);
	await assert.rejects(canonicalMacosSdkRoot('SDKs/MacOSX.sdk'), /absolute normalized path/iu);
});

function response(bytes, options = {}) {
	return {
		ok: true, status: 200, url: options.url ?? REDIRECT_URL,
		headers: { get: (name) => name.toLowerCase() === 'content-length' ? String(bytes.byteLength) : null },
		body: {
			async *[Symbol.asyncIterator]() { yield bytes; },
		},
	};
}

function jobSource(workflow, name, next) {
	const start = workflow.indexOf(`  ${name}:\n`);
	assert.notEqual(start, -1, name);
	const end = next === null ? workflow.length : workflow.indexOf(`  ${next}:\n`, start + 1);
	assert.notEqual(end, -1, next);
	return workflow.slice(start, end);
}

function assertJobDependencies(job, required) {
	const dependencies = new Set(typeof job?.needs === 'string' ? [job.needs] : job?.needs);
	for (const dependency of required) {
		assert.ok(dependencies.has(dependency), `the native compile/deployment gate must depend on ${dependency}`);
	}
}

function stepSource(job, name, next) {
	const start = job.indexOf(`      - name: ${name}\n`);
	assert.notEqual(start, -1, name);
	const end = job.indexOf(`      - name: ${next}\n`, start + 1);
	assert.notEqual(end, -1, next);
	return job.slice(start, end);
}

function escapeRegExp(value) {
	return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

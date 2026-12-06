/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { access, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

import { prepareDesktopNightlyTests } from '../scripts/desktop-nightly-tests-prepare.mjs';
import {
	createFixture, listStagedPackages, readJson, writeFixturePackage,
} from './helpers/nightly-tests-staging-fixture.js';
import {
	NIGHTLY_TEST_RUNTIME_PACKAGE_ROOTS,
	stageDesktopNightlyTests,
} from '../scripts/lib/desktop-nightly-tests-staging.mjs';

const EXPECTED_RUNTIME_PACKAGES = [
	'@axe-core/playwright',
	'@echogarden/pffft-wasm',
	'@esbuild/linux-x64',
	'@ffmpeg/core',
	'@ffmpeg/ffmpeg',
	'@ffmpeg/types',
	'@fontsource/inter',
	'@jridgewell/resolve-uri',
	'@jridgewell/sourcemap-codec',
	'@jridgewell/trace-mapping',
	'@noble/hashes',
	'@playwright/test',
	'@types/dom-mediacapture-transform',
	'@types/dom-webcodecs',
	'@types/istanbul-lib-coverage',
	'@zip.js/zip.js',
	'@vitejs/plugin-react',
	'@webgpu/types',
	`@rolldown/binding-${process.platform}-${process.arch}`,
	'canvaskit-wasm',
	'lightningcss',
	`lightningcss-${process.platform}-${process.arch}`,
	'react',
	'react-dom',
	'rolldown',
	'scheduler',
	'vite',
	'axe-core',
	'convert-source-map',
	'esbuild',
	'fflate',
	'js-synthesizer',
	'libadlmidi-js',
	'mediabunny',
	'midi-file',
	'playwright',
	'playwright-core',
	'saxes',
	'sql.js',
	'typescript',
	'v8-to-istanbul',
	'xmlchars',
].sort((left, right) => left.localeCompare(right));

const BURN_IN_FONT_FILES = [
	'inter-cyrillic-ext-600-normal.woff',
	'inter-cyrillic-600-normal.woff',
	'inter-greek-ext-600-normal.woff',
	'inter-greek-600-normal.woff',
	'inter-latin-ext-600-normal.woff',
	'inter-latin-600-normal.woff',
	'inter-vietnamese-600-normal.woff',
];

test('nightly test staging creates a hermetic, manifest-bound Playwright payload', async (context) => {
	const fixture = await createFixture(context);
	const result = await stageDesktopNightlyTests({
		repositoryRoot: fixture.repositoryRoot,
		outputRoot: fixture.outputRoot,
		browserSourceRoot: fixture.browserSourceRoot,
		sourceRevision: 'a'.repeat(40),
		target: { platform: 'linux', arch: 'x64' },
	});

	assert.equal(result.outputRoot, fixture.outputRoot);
	for (const source of [
		'desktop/plugin-scan-results.ts', 'desktop/native-services-queue-status-projection.ts',
		'vendor/audacity-design-system/components/src/component-copy.ts',
		'vendor/audacity-design-system/components/src/TimeCode/time-code-musical-context.ts',
		'tests/helpers/read-wave-pcm.ts', 'tests/helpers/read-riff-chunks.ts',
		'tests/helpers/audacity-damaged-overflow-fixture.ts',
		'tests/helpers/rex-import-fixture.ts', 'tests/fixtures/rex/stereo-24.rx2',
		'functions/download/audacity/index.ts', 'public/download.css', 'public/audacity-download.css',
	]) {
		assert.deepEqual(await readFile(join(fixture.outputRoot, source)),
			await readFile(new URL(`../${source}`, import.meta.url)),
			`${source} must reach the packaged runner with its exact maintained bytes`);
	}
	assert.deepEqual(
		await readFile(join(fixture.outputRoot, 'tests/helpers/scape-archive-rewrite.js')),
		await readFile(new URL('./helpers/scape-archive-rewrite.js', import.meta.url)),
		'the nightly label clipboard test must receive the original archive rewrite helper bytes',
	);
	assert.deepEqual(
		await readFile(join(fixture.outputRoot, 'scripts/lib/browser-coverage-cleanup.ts')),
		await readFile(new URL('../scripts/lib/browser-coverage-cleanup.ts', import.meta.url)),
		'the nightly Chromium collectors must receive the original cleanup helper bytes',
	);
	assert.deepEqual(
		await readFile(join(fixture.outputRoot, 'tests/helpers/riff-info-length-fixtures.ts')),
		await readFile(new URL('./helpers/riff-info-length-fixtures.ts', import.meta.url)),
		'the RIFF text-boundary browser test must receive its original fixture loader',
	);
	assert.deepEqual(
		await readFile(join(fixture.outputRoot, 'native/soundscaper-professional-host/tests/os_audio_codec_self_test.cpp')),
		await readFile(new URL('../native/soundscaper-professional-host/tests/os_audio_codec_self_test.cpp', import.meta.url)),
		'the native codec browser fixtures must receive their pinned canary source bytes',
	);
	assert.deepEqual(
		await readFile(join(fixture.outputRoot, 'vendor/audacity-design-system/components/src/Track/track-fade-handle-geometry.ts')),
		await readFile(new URL('../vendor/audacity-design-system/components/src/Track/track-fade-handle-geometry.ts', import.meta.url)),
		'the generated thumbnail browser harness must receive its original fade geometry helper bytes',
	);
	const releaseReader = await import(pathToFileURL(join(fixture.outputRoot, 'scripts/lib/product-release-lines.mjs')).href);
	const recorderUrl = new URL('../fixtures/bwfmetaedit-ixml-clock.wav.base64',
		pathToFileURL(join(fixture.outputRoot, 'tests/browser/example.spec.js')));
	const recorder = Buffer.from(await readFile(recorderUrl, 'utf8'), 'base64');
	for (const file of ['arabic.woff2', 'cjk.woff2', 'arabic-OFL.txt', 'cjk-OFL.txt', 'sources.json']) {
		const path = `tests/fixtures/motionscaper-fonts/${file}`;
		assert.deepEqual(await readFile(join(fixture.outputRoot, path)), await readFile(new URL(`../${path}`, import.meta.url)), `retained font bytes and attribution survive staging: ${file}`);
	}
	const originalRecorder = Buffer.from(await readFile(new URL('./fixtures/bwfmetaedit-ixml-clock.wav.base64', import.meta.url), 'utf8'), 'base64');
	assert.deepEqual(recorder, originalRecorder);
	assert.equal(recorder.readUInt32LE(recorder.indexOf('fmt ') + 12), 48_000);
	assert.ok(recorder.toString('utf8').includes('<SYNC_POINT_LOW>24000</SYNC_POINT_LOW>'));
	for (const file of [
		'ffmpeg-ima-info.wav.base64', 'ffmpeg-long-info.wav.gz.base64', 'ffmpeg-mp3-info.wav.base64',
		'ffmpeg-pcm-info.wav.base64', 'ffmpeg-short-info.wav.gz.base64',
		'twolame-0.4.0-sine.mp2.base64',
		'chromium-audio-only.webm.base64', 'libsndfile-float32.aifc.base64',
		'libsndfile-utf8-text.aiff.base64', 'libsndfile-zero-based-cues.wav.base64', 'python-uncompressed.aif.base64',
	]) {
		const url = new URL(`../fixtures/${file}`, recorderUrl);
		assert.deepEqual(await readFile(url), await readFile(new URL(`./fixtures/${file}`, import.meta.url)),
			`the staged browser must read the original ${file} bytes`);
	}
	const releaseLines = await readJson(join(fixture.outputRoot, 'config/product-release-lines.json'));
	const soundscaper = releaseLines.products.soundscaper;
	assert.equal(releaseReader.resolveProductApplicationVersion('soundscaper'),
		soundscaper[soundscaper.applicationVersionChannel].version);
	assert.deepEqual(NIGHTLY_TEST_RUNTIME_PACKAGE_ROOTS, [
		'@axe-core/playwright',
		'@echogarden/pffft-wasm',
		'@ffmpeg/core',
		'@ffmpeg/ffmpeg',
		'@fontsource/inter',
		'@noble/hashes',
		'@playwright/test',
		'@zip.js/zip.js',
		'@vitejs/plugin-react',
		'canvaskit-wasm',
		'esbuild',
		'fflate',
		'js-synthesizer',
		'libadlmidi-js',
		'mediabunny',
		'midi-file',
		'react',
		'react-dom',
		'saxes',
		'sql.js',
		'typescript',
		'v8-to-istanbul',
		'vite',
	]);

	const packageMetadata = await readJson(join(fixture.outputRoot, 'package.json'));
	assert.deepEqual(packageMetadata, {
		name: 'soundscaper-nightly-tests',
		productName: 'Soundscaper Nightly Tests',
		desktopName: 'org.soundscaper.desktop.nightly-tests',
		version: '1.0.0-rc.1',
		description: 'Portable Soundscaper Playwright browser test runner',
		main: 'desktop/nightly-tests-main.mjs',
		type: 'module',
		private: true,
		license: 'AGPL-3.0-only',
	});

	for (const relativePath of [
		...['flac', 'mpeg-audio', 'opus', 'vorbis', 'wavpack'].map((format) => `desktop/bundled-${format}-stream.ts`),
		'desktop/desktop-audio-codec-capability-contract.ts',
		'desktop/desktop-audio-codec-encode-rates.ts',
		'desktop/desktop-audio-codec-operation-contract.ts',
		'desktop/desktop-audio-decode-formats.ts',
		'desktop/desktop-video-codec-operation-contract.ts',
		'desktop/coverage-checkpoint-exit.mjs',
		'desktop/nightly-tests-main.mjs',
		...['nightly-tests-control', 'nightly-tests-checkpoint-reporter', 'nightly-tests-pause-reports', 'process-tree-termination'].map((name) => `desktop/${name}.ts`),
		'desktop/nightly-tests-assistance-host.mjs',
		'desktop/nightly-tests-editor-host.mjs',
		'desktop/nightly-tests-assistance.html',
		'desktop/nightly-tests-manifest.mjs',
		'desktop/nightly-tests-progress-window.mjs',
		'desktop/nightly-tests-progress.html',
		'desktop/nightly-tests-progress-renderer.js',
		'desktop/nightly-tests-progress.css',
		'desktop/soak-debug-dialog.mjs',
		'desktop/soak-debug-process-metrics.mjs',
		'scripts/lib/desktop-nightly-tests-runtime.mjs',
		'scripts/lib/desktop-nightly-tests-playwright-child.mjs',
		'scripts/lib/desktop-nightly-tests-child-bootstrap.mjs',
		'scripts/lib/desktop-nightly-tests-progress-reporter.mjs',
		'scripts/lib/desktop-nightly-tests-phases.mjs',
		'scripts/lib/pages-site-static-server.mjs',
		'scripts/lib/product-web-routing.mjs',
		'scripts/lib/build-worker-chunk-groups.mjs',
		'scripts/lib/build-worker-chunks.mjs',
		'scripts/lib/desktop-nightly-tests-local-assistance.mjs',
		'scripts/lib/local-model-real-test-cases.mjs',
		'scripts/lib/local-model-mirror-publication.mjs',
		'config/local-model-catalog.json',
		'config/local-model-real-test-cases.json',
		'config/milestone-7-model-catalog-tasks.json',
		'scripts/lib/desktop-nightly-tests-static-response.mjs',
		'scripts/lib/static-response-headers.mjs',
		'scripts/lib/desktop-nightly-tests-product-sites.mjs',
		'scripts/lib/desktop-nightly-tests-static-route.mjs',
		'scripts/lib/desktop-nightly-tests-metrics.mjs',
		'scripts/lib/desktop-nightly-tests-packaged-coverage.mjs',
		'scripts/lib/desktop-packaged-product-executable.mjs',
		'scripts/lib/desktop-nightly-tests-packaged-runtime.mjs',
		'scripts/lib/desktop-nightly-tests-presentation.mjs',
		'scripts/lib/soundscaper-soak-desktop-playwright.mjs',
		'scripts/lib/soundscaper-soak-media.mjs',
		'scripts/lib/soundscaper-soak-playwright.mjs',
		'scripts/lib/soundscaper-soak-scape-custody.mjs',
		'scripts/lib/soundscaper-soak-workflows.mjs',
		'scripts/lib/browser-dynamic-coverage-sources.mjs',
		'scripts/lib/browser-coverage-cleanup.ts',
		'scripts/lib/browser-service-worker-coverage.mjs',
		'scripts/lib/browser-target-coverage-state.mjs',
		'scripts/lib/browser-target-source-coverage.mjs',
		'scripts/lib/browser-webassembly-coverage.mjs',
		'scripts/lib/cdp-javascript-coverage.mjs',
		'scripts/lib/browser-target-coverage.mjs',
		'scripts/lib/e2e-coverage-integrity.mjs',
		'scripts/lib/canonical-json.mjs',
		'scripts/lib/e2e-coverage-prefixes.mjs',
		'scripts/lib/e2e-coverage-source-maps.mjs',
		'scripts/lib/macro-dynamic-coverage.mjs',
		'scripts/lib/navigation-coverage-checkpoint.mjs',
		'scripts/lib/packaged-executable-resource-identity.mjs',
		'scripts/lib/packaged-webassembly-coverage.mjs',
		'scripts/collect-m3-longform-editorial-quality.mjs',
		'scripts/collect-m4-production-parity-quality.mjs',
		'scripts/collect-m4b2-keyframe-parity-quality.mjs',
		'scripts/lib/quality-budget-config.mjs',
		'config/accessibility-wcag-baseline.json',
		'config/quality-budgets.json',
		'evidence/nyquist-plugin-publication/catalog-metadata-ed168a19631ec48d0029dfb5c17d16c339a174c1.json',
		'config/playwright/playwright.nightly-metrics.config.mjs',
		'config/playwright/playwright.nightly-packaged-coverage.config.mjs',
		'config/playwright/playwright.nightly-packaged-metrics.config.mjs',
		'config/playwright/playwright.nightly-local-assistance.config.mjs',
		'config/playwright/playwright.nightly-tests.config.mjs',
		'sites/soundscaper/en/index.html',
		'sites/soundscaper/.browser-product-build.json',
		'sites/framescaper/en/index.html',
		'sites/framescaper/.browser-product-build.json',
		'sites/motionscaper/en/index.html',
		'sites/motionscaper/.browser-product-build.json',
		'sites/soundscaper-source-maps/app.js.map',
		'sites/framescaper-source-maps/app.js.map',
		'sites/motionscaper-source-maps/app.js.map',
		'handbook/src/content/docs/reference/macro-programs.md',
		'tests/browser/example.spec.js',
		'tests/browser/dual-origin/framescaper-service-worker.spec.js',
		'tests/browser/audio-editor-soak-debug.spec.js',
		'tests/electron/local-assistance-models/example.spec.js',
		'tests/browser/example.spec.js-snapshots/example-chromium-linux.png',
		'tests/aup3-fixture.js',
		'tests/helpers/aup4-database-harness.js',
		'tests/helpers/png-fixture.mjs',
		'tests/helpers/lightscaper-current-catalog-companions-fixture.ts',
		'tests/helpers/lightscaper-current-library-loop-fixture.ts',
		'tests/helpers/framescaper-ordinary-animation-fixture.ts',
		'tests/helpers/framescaper-ordinary-high-precision-image-fixture.ts',
		'tests/helpers/interchange-reference.ts',
		'tests/helpers/interchange-top-clip.ts',
		'tests/helpers/libsndfile-rifx-fixture.ts',
		'tests/helpers/matroska-audio-import-fixture.ts',
		'tests/fixtures/aup4-native-rich.js',
		'tests/fixtures/bwfmetaedit-cp1252-info.wav.base64',
		'tests/fixtures/nyquist-archive/manifest.json.gz',
		'tests/fixtures/nyquist-archive/10bandeq.ny.gz',
		'tests/fixtures/nyquist-archive/NOTICE.md',
		'tests/fixtures/nyquist-archive/LICENSE-GPL-2.0.txt',
		'tests/fixtures/nyquist-archive/LICENSE-GPL-3.0.txt',
		'src/common/editor/example.ts',
		'vendor/audacity-design-system/tokens/src/themes/dark.v2.ts',
		'vendor/audacity-design-system/tokens/src/themes/light.v2.ts',
		'vendor/audacity-design-system/components/src/utils/roseus-colormap.ts',
		'.local-browsers/chromium-101/INSTALLATION_COMPLETE',
		'.local-browsers/chromium-101/libalias',
		'.local-browsers/ffmpeg-104/INSTALLATION_COMPLETE',
		'.local-browsers/winldd-105/INSTALLATION_COMPLETE',
		'licenses/Soundscaper-AGPL-3.0.txt',
		'licenses/THIRD_PARTY_LICENSES.md',
		'licenses/LICENSES/Playwright-winldd-MIT.txt',
		'licenses/node_modules/@playwright/test/LICENSE',
		'licenses/node_modules/@playwright/test/NOTICE',
		'licenses/node_modules/playwright/ThirdPartyNotices.txt',
		'licenses/node_modules/playwright-core/ThirdPartyNotices.txt',
		'licenses/node_modules/@axe-core/playwright/LICENSE',
		'licenses/node_modules/@echogarden/pffft-wasm/COPYING',
		'licenses/node_modules/@fontsource/inter/LICENSE',
		'licenses/node_modules/axe-core/LICENSE-3RD-PARTY.txt',
	]) await access(join(fixture.outputRoot, relativePath));
	assert.equal(await readFile(join(fixture.outputRoot, 'tests/helpers/lightscaper-current-catalog-companions-fixture.ts'), 'utf8'),
		await readFile(new URL('./helpers/lightscaper-current-catalog-companions-fixture.ts', import.meta.url), 'utf8'));
	assert.equal(await readFile(join(fixture.outputRoot, 'tests/helpers/lightscaper-current-library-loop-fixture.ts'), 'utf8'),
		await readFile(new URL('./helpers/lightscaper-current-library-loop-fixture.ts', import.meta.url), 'utf8'));
	for (const name of BURN_IN_FONT_FILES) {
		await access(join(fixture.outputRoot, 'node_modules/@fontsource/inter/files', name));
	}
	await access(join(fixture.outputRoot,
		'node_modules/@fontsource/inter/files/inter-latin-700-normal.woff2'));
	await assert.rejects(() => access(join(fixture.outputRoot, 'tests/browser/AGENTS.md')), /ENOENT/u);
	await assert.rejects(() => access(join(fixture.outputRoot, 'tests/browser/handbook')), /ENOENT/u);
	await assert.rejects(
		() => access(join(fixture.outputRoot, 'node_modules/playwright-core/.local-browsers')),
		/ENOENT/u,
	);
	assert.equal((await lstat(join(fixture.outputRoot, '.local-browsers/chromium-101/libalias'))).isSymbolicLink(), true);

	const stagedPackages = await listStagedPackages(join(fixture.outputRoot, 'node_modules'));
	assert.deepEqual(stagedPackages, EXPECTED_RUNTIME_PACKAGES);
	const manifest = await readJson(join(fixture.outputRoot, 'stage-manifest.json'));
	assert.equal(manifest.schemaVersion, 1);
	assert.equal(manifest.kind, 'soundscaper-desktop-nightly-tests');
	assert.equal(manifest.applicationVersion, '1.0.0-rc.1');
	assert.equal(manifest.sourceRevision, 'a'.repeat(40));
	assert.deepEqual(manifest.target, { platform: 'linux', arch: 'x64' });
	assert.deepEqual(manifest.browserRevisions, {
		chromium: '101',
		ffmpeg: '104',
		winldd: '105',
	});
	assert.deepEqual(manifest.runtimePackages.map(({ name }) => name), EXPECTED_RUNTIME_PACKAGES);
	assert.deepEqual(manifest.payload.map(({ path }) => path), [
		'.local-browsers',
		'config',
		'evidence',
		'handbook',
		'sites',
		'licenses',
		'node_modules',
		'package.json',
		'src',
		'tests',
		'vendor',
	]);
	for (const descriptor of manifest.payload) {
		assert.ok(Number.isSafeInteger(descriptor.byteLength) && descriptor.byteLength > 0);
		assert.ok(Number.isSafeInteger(descriptor.fileCount) && descriptor.fileCount > 0);
		assert.match(descriptor.sha256, /^[a-f\d]{64}$/u);
	}

	const firstManifest = await readFile(join(fixture.outputRoot, 'stage-manifest.json'), 'utf8');
	await stageDesktopNightlyTests({
		repositoryRoot: fixture.repositoryRoot,
		outputRoot: fixture.outputRoot,
		browserSourceRoot: fixture.browserSourceRoot,
		sourceRevision: 'a'.repeat(40),
		target: { platform: 'linux', arch: 'x64' },
	});
	assert.equal(await readFile(join(fixture.outputRoot, 'stage-manifest.json'), 'utf8'), firstManifest);
});

test('nightly test preparation creates the clean-checkout desktop icon and default payload', async (context) => {
	const fixture = await createFixture(context);
	const result = await prepareDesktopNightlyTests({
		repositoryRoot: fixture.repositoryRoot,
		sourceRevision: 'b'.repeat(40),
		target: { platform: 'mac', arch: 'arm64' },
	});
	assert.equal(result.outputRoot, join(fixture.repositoryRoot, '.desktop-build/nightly-tests'));
	const icon = await readFile(join(fixture.repositoryRoot, '.desktop-build/icons/icon.png'));
	assert.deepEqual([...icon.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
	const splash = await readFile(join(fixture.repositoryRoot, '.desktop-build/icons/nightly-tests-splash.bmp'));
	assert.equal(splash.toString('ascii', 0, 2), 'BM');
});

test('nightly staging retains the public calendar name separately from the numeric package version', async (context) => {
	const fixture = await createFixture(context);
	const packagePath = join(fixture.repositoryRoot, 'package.json');
	const metadata = await readJson(packagePath);
	await writeFile(packagePath, JSON.stringify({ ...metadata, version: '2026.1111.2', releaseVersion: 'Soundscaper-rc.2026.Nov.11.a' }));
	const result = await stageDesktopNightlyTests(fixture);
	assert.equal(result.manifest.applicationVersion, 'Soundscaper-rc.2026.Nov.11.a');
	const packaged = await readJson(join(fixture.outputRoot, 'package.json'));
	assert.equal(packaged.version, '2026.1111.2');
	assert.equal(packaged.releaseVersion, 'Soundscaper-rc.2026.Nov.11.a');
});

test('nightly test staging rejects missing inputs before replacing an existing payload', async (context) => {
	const fixture = await createFixture(context);
	await mkdir(fixture.outputRoot, { recursive: true });
	await writeFile(join(fixture.outputRoot, 'keep.txt'), 'existing payload\n');
	await rm(join(fixture.repositoryRoot, 'config/playwright/playwright.nightly-tests.config.mjs'));

	await assert.rejects(
		() => stageDesktopNightlyTests({
			repositoryRoot: fixture.repositoryRoot,
			outputRoot: fixture.outputRoot,
			browserSourceRoot: fixture.browserSourceRoot,
		}),
		/required nightly test Playwright config.*missing/iu,
	);
	assert.equal(await readFile(join(fixture.outputRoot, 'keep.txt'), 'utf8'), 'existing payload\n');
});

test('nightly test staging requires the dedicated WinLDD MIT notice before replacing a payload', async (context) => {
	const fixture = await createFixture(context);
	await mkdir(fixture.outputRoot, { recursive: true });
	await writeFile(join(fixture.outputRoot, 'keep.txt'), 'existing payload\n');
	await rm(join(fixture.repositoryRoot, 'LICENSES/Playwright-winldd-MIT.txt'));

	await assert.rejects(
		() => stageDesktopNightlyTests({
			repositoryRoot: fixture.repositoryRoot,
			outputRoot: fixture.outputRoot,
			browserSourceRoot: fixture.browserSourceRoot,
		}),
		/required Playwright WinLDD MIT notice.*missing/iu,
	);
	assert.equal(await readFile(join(fixture.outputRoot, 'keep.txt'), 'utf8'), 'existing payload\n');
});

test('nightly test staging admits exactly one esbuild binary package for the target', async (context) => {
	const fixture = await createFixture(context);
	const scopeRoot = join(fixture.repositoryRoot, 'node_modules/@esbuild');

	// Two installed binary packages leave the payload unable to say which binary
	// its target runs, and none leaves the bundling specs without a compiler.
	await writeFixturePackage(fixture.repositoryRoot, '@esbuild/win32-arm64', {});
	await assert.rejects(
		() => stageDesktopNightlyTests({
			repositoryRoot: fixture.repositoryRoot,
			outputRoot: fixture.outputRoot,
			browserSourceRoot: fixture.browserSourceRoot,
		}),
		/exactly one @esbuild binary package.*found 2.*linux-x64, win32-arm64/isu,
	);

	await rm(scopeRoot, { recursive: true });
	await assert.rejects(
		() => stageDesktopNightlyTests({
			repositoryRoot: fixture.repositoryRoot,
			outputRoot: fixture.outputRoot,
			browserSourceRoot: fixture.browserSourceRoot,
		}),
		/installed esbuild binary package scope is missing/iu,
	);
});

test('nightly fixture toolchains retain installed nested versions and refuse incomplete native bindings', async (context) => {
	const fixture = await createFixture(context);
	const { resolveNightlyTestRuntimePackages } = await import('../scripts/lib/desktop-nightly-tests-staging.mjs');
	const root = fixture.repositoryRoot;
	const nestedOwner = join(root, 'node_modules/canvaskit-wasm');
	await rm(join(root, 'node_modules/@webgpu/types'), { recursive: true });
	await writeFixturePackage(nestedOwner, '@webgpu/types', { version: '0.1.21', dependencies: { 'nested-missing': '1.0.0' } });
	await assert.rejects(resolveNightlyTestRuntimePackages(root), /Required runtime package nested-missing is missing/u);
	await writeFixturePackage(nestedOwner, '@webgpu/types', { version: '0.1.21' });
	const packages = await resolveNightlyTestRuntimePackages(root);
	assert.ok(packages.some(entry => entry.name === 'canvaskit-wasm'));
	assert.ok(!packages.some(entry => entry.name === '@webgpu/types'), 'nested version stays inside its owning package instead of being flattened');
	await stageDesktopNightlyTests({ repositoryRoot: root, outputRoot: fixture.outputRoot, browserSourceRoot: fixture.browserSourceRoot });
	assert.equal((await readJson(join(fixture.outputRoot, 'node_modules/canvaskit-wasm/node_modules/@webgpu/types/package.json'))).version, '0.1.21');
	const binding = `@rolldown/binding-${process.platform}-${process.arch}`;
	const metadataPath = join(root, 'node_modules', binding, 'package.json');
	const metadata = await readJson(metadataPath);
	await writeFile(metadataPath, JSON.stringify({ ...metadata, version: '9.9.9' }));
	await assert.rejects(resolveNightlyTestRuntimePackages(root), /native binding .*pinned version/u);
	await writeFile(metadataPath, JSON.stringify({ ...metadata, cpu: ['unrelated-architecture'] }));
	await assert.rejects(resolveNightlyTestRuntimePackages(root), /native binding .*installed target/u);
	await rm(join(root, 'node_modules', binding), { recursive: true });
	await assert.rejects(resolveNightlyTestRuntimePackages(root), /exact installed target-native binding closure/u);
});

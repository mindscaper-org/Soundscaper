/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	lstat, mkdir, mkdtemp, readFile,
	readdir, rm, symlink, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { NIGHTLY_MOTION_FIXTURE_INPUTS } from '../../scripts/lib/desktop-nightly-tests-motion-fixture-inputs.mjs';
import { NIGHTLY_BROWSER_MEDIA_INPUTS } from '../../scripts/lib/desktop-nightly-tests-browser-media-inputs.mjs';
import nativeFixtureSources from '../../scripts/lib/desktop-nightly-tests-native-fixture-inputs.cjs';

const BURN_IN_FONT_FILES = [
	'inter-cyrillic-ext-600-normal.woff',
	'inter-cyrillic-600-normal.woff',
	'inter-greek-ext-600-normal.woff',
	'inter-greek-600-normal.woff',
	'inter-latin-ext-600-normal.woff',
	'inter-latin-600-normal.woff',
	'inter-vietnamese-600-normal.woff',
];
const OCR_FIXTURE_FONT_FILE = 'inter-latin-700-normal.woff2';

/**
 * A minimal checkout the nightly-tests payload can be staged out of.
 *
 * Both staging suites build against this rather than the real repository, so a test can
 * make the checkout wrong — a symlink that escapes it, a package with no notice, two
 * esbuild binaries — without touching anything a developer is working in.
 */

export async function createFixture(context) {
	const temporaryRoot = await mkdtemp(join(tmpdir(), 'soundscaper-nightly-stage-'));
	context.after(() => rm(temporaryRoot, { recursive: true, force: true }));
	const repositoryRoot = join(temporaryRoot, 'repository');
	const outputRoot = join(repositoryRoot, '.desktop-build/nightly-tests');
	await writeFixtureFile(repositoryRoot, 'package.json', `${JSON.stringify({
		name: 'soundscaper',
		version: '1.0.0-rc.1',
	})}\n`);
	for (const [path, body] of [
		...await Promise.all(nativeFixtureSources.map(async (source) => [
			source, await readFile(new URL(`../../${source}`, import.meta.url), 'utf8'),
		])),
		...await Promise.all(NIGHTLY_MOTION_FIXTURE_INPUTS.map(async ({ source }) => [source, await readFile(new URL(`../../${source}`, import.meta.url))])),
		['LICENSE', 'AGPL fixture\n'],
		['tests/helpers/ses-fixture.ts', await readFile(new URL('./ses-fixture.ts', import.meta.url), 'utf8')],
		['THIRD_PARTY_LICENSES.md', '# Fixture notices\n'],
		['functions/download/index.ts', await readFile(new URL('../../functions/download/index.ts', import.meta.url), 'utf8')],
		['vendor/interchange-conformance/.provisioned.json', '{"packages":[]}\n'],
		['vendor/interchange-conformance/python/PYTHON.json', '{"python_exe":"install/bin/python3.12"}\n'],
		['vendor/interchange-conformance/python/install/bin/python3.12', 'interpreter fixture\n'],
		['vendor/interchange-conformance/python/licenses/LICENSE.cpython.txt', 'Python license fixture\n'],
		['vendor/interchange-conformance/opentimelineio/__init__.py', '# reader fixture\n'],
		['vendor/interchange-conformance/otio_cmx3600_adapter/cmx_3600.py', '# EDL adapter fixture\n'],
		['vendor/interchange-conformance/otio_fcpx_xml_adapter/fcpx_xml.py', '# FCPXML adapter fixture\n'],
		['scripts/lib/interchange-python.mjs', await readFile(new URL('../../scripts/lib/interchange-python.mjs', import.meta.url), 'utf8')],
		['LICENSES/GPL-3.0.txt', 'GPL fixture\n'],
		['LICENSES/Playwright-winldd-MIT.txt', 'WinLDD MIT fixture\n'],
		['public/logo/soundscaper.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="4" viewBox="0 0 8 4"><path d="M0 0h8v4H0z"/></svg>\n'],
		['functions/download/index.ts', 'export const fixtureHandler = true;\n'],
		...await Promise.all(['functions/download/audacity/index.ts', 'public/download.css', 'public/audacity-download.css'].map(async source => [
			source, await readFile(new URL(`../../${source}`, import.meta.url), 'utf8'),
		])),
		['config/playwright/playwright.nightly-tests.config.mjs', 'export default {};\n'],
		['config/playwright/playwright.nightly-metrics.config.mjs', 'export default {};\n'],
		['config/playwright/playwright.nightly-dual-origin.config.mjs', 'export default {};\n'],
		['config/playwright/playwright.nightly-packaged-coverage.config.mjs', 'export default {};\n'],
		['config/playwright/playwright.nightly-packaged-metrics.config.mjs', 'export default {};\n'],
		['config/playwright/playwright.nightly-local-assistance.config.mjs', 'export default {};\n'],
		['config/accessibility-wcag-baseline.json', '{"routes":[]}\n'],
		['config/quality-budgets.json', '{"measurementPolicy":{"timingWorkers":1,"benchmarkRetries":0}}\n'],
		['evidence/nyquist-plugin-publication/catalog-metadata-ed168a19631ec48d0029dfb5c17d16c339a174c1.json', '{"catalog":"fixture"}\n'],
		['tests/fixtures/nyquist-archive/manifest.json.gz', 'fixture manifest\n'],
		['tests/fixtures/nyquist-archive/10bandeq.ny.gz', 'fixture plugin\n'],
		['tests/fixtures/nyquist-archive/NOTICE.md', 'Fixture archive notice\n'],
		['tests/fixtures/nyquist-archive/LICENSE-GPL-2.0.txt', 'GPL-2.0 fixture notice\n'],
		['tests/fixtures/nyquist-archive/LICENSE-GPL-3.0.txt', 'GPL-3.0 fixture notice\n'],
		['desktop/coverage-checkpoint-exit.mjs', 'export const exitAfterCoverageCheckpoint = true;\n'],
		['desktop/nightly-tests-main.mjs', 'export const launcher = true;\n'],
		...['nightly-tests-control', 'nightly-tests-checkpoint-reporter', 'nightly-tests-pause-reports', 'process-tree-termination'].map((name) => [`desktop/${name}.ts`, 'export const control = true;\n']),
		['desktop/nightly-tests-assistance-host.mjs', 'export const assistanceHost = true;\n'],
		['desktop/nightly-tests-editor-host.mjs', 'export const editorHost = true;\n'],
		['desktop/nightly-tests-assistance.html', '<!doctype html><title>Model tests</title>\n'],
		['desktop/nightly-tests-manifest.mjs', 'export const manifest = true;\n'],
		['desktop/nightly-tests-progress-window.mjs', 'export const progressWindow = true;\n'],
		['desktop/nightly-tests-progress.html', '<!doctype html><title>Test progress</title>\n'],
		['desktop/nightly-tests-progress-renderer.js', 'globalThis.progress = true;\n'],
		['desktop/nightly-tests-progress.css', 'progress { width: 100%; }\n'],
		['desktop/soak-debug-dialog.mjs', 'export const soakDialog = true;\n'],
		['desktop/soak-debug-process-metrics.mjs', 'export const soakMetrics = true;\n'],
		...['flac', 'mpeg-audio', 'opus', 'vorbis', 'wavpack'].map((format) => [
			`desktop/bundled-${format}-stream.ts`, 'export const fixtureSupport = true;\n',
		]),
		...await Promise.all([
			'audiocom-authorization.ts', 'audiocom-links.ts', 'constants.js', 'desktop-video-h264-encoder.ts', 'file-associations.js', 'file-capabilities.js', 'freesound-integration.js',
			'main-file-capability-ipc.mjs', 'product.json', 'protocol.js', 'read-capability-admission.js',
			'read-capability-range-stream.js', 'read-capability-request-lease.js', 'read-capability-support.js',
			'read-selection-service.js', 'save-publication-mode.js', 'save-space.js', 'save-targets.js', 'validation.js', 'original-file-identity.ts', 'original-file-overwrite.ts', 'read-capability-helper-grant.ts',
		].map(async (file) => [`desktop/${file}`, await readFile(new URL(`../../desktop/${file}`, import.meta.url), 'utf8')])),
		['desktop/desktop-audio-codec-capability-contract.ts', 'export const capability = true;\n'],
		['desktop/desktop-audio-codec-encode-rates.ts', 'export const encodeRates = true;\n'],
		['desktop/desktop-audio-codec-operation-contract.ts', 'export const operation = true;\n'],
		['desktop/desktop-audio-decode-formats.ts', 'export const importProfiles = true;\n'],
		['desktop/desktop-audio-stream-contract.ts', 'export const audioStream = true;\n'],
		['desktop/desktop-video-codec-operation-contract.ts', 'export const videoOperation = true;\n'],
		['scripts/lib/desktop-nightly-tests-runtime.mjs', 'export const runtime = true;\n'],
		['scripts/lib/desktop-nightly-tests-playwright-child.mjs', 'export const playwrightChild = true;\n'],
		['scripts/lib/desktop-nightly-tests-child-bootstrap.mjs', 'export const bootstrap = true;\n'],
		['scripts/lib/desktop-nightly-tests-progress-reporter.mjs', 'export default class NightlyProgressReporter {}\n'],
		['scripts/lib/desktop-nightly-tests-phases.mjs', 'export const phases = true;\n'],
		['scripts/lib/desktop-nightly-tests-dual-origin.mjs', 'export const dualOrigin = true;\n'],
		['scripts/lib/pages-site-static-server.mjs', 'export const pagesServer = true;\n'],
		['scripts/lib/product-web-routing.mjs', 'export const routing = true;\n'],
		['scripts/lib/build-worker-chunk-groups.mjs', 'export const workerChunkGroups = [];\n'],
		['scripts/lib/build-worker-chunks.mjs', 'export const workerChunkGroups = [];\n'],
		['scripts/lib/desktop-nightly-tests-local-assistance.mjs', 'export const realModels = true;\n'],
		['scripts/lib/local-model-real-test-cases.mjs', 'export const modelCases = true;\n'],
		['scripts/lib/local-model-mirror-publication.mjs', 'export const publicDelivery = true;\n'],
		['config/local-model-catalog.json', '{"entries":[]}\n'],
		['config/local-model-real-test-cases.json', '{"cases":[]}\n'],
		['config/milestone-7-model-catalog-tasks.json', await readFile(new URL('../../config/milestone-7-model-catalog-tasks.json', import.meta.url), 'utf8')],
		['scripts/lib/desktop-nightly-tests-static-response.mjs', 'export const staticResponse = true;\n'],
		['scripts/lib/static-response-headers.mjs', 'export const staticResponseHeaders = true;\n'],
		['scripts/lib/static-site-content-types.mjs', 'export const staticSiteContentTypes = true;\n'],
		['scripts/lib/desktop-nightly-tests-product-sites.mjs', 'export const productSites = true;\n'],
		['scripts/lib/desktop-nightly-tests-static-route.mjs', 'export const staticRoute = true;\n'],
		['scripts/lib/desktop-nightly-tests-metrics.mjs', 'export const metricsRuntime = true;\n'],
		['scripts/lib/desktop-nightly-tests-packaged-coverage.mjs', 'export const packagedCoverage = true;\n'],
		['scripts/lib/desktop-packaged-product-executable.mjs', 'export const productExecutable = true;\n'],
		['scripts/lib/desktop-nightly-tests-packaged-runtime.mjs', 'export const packagedRuntime = true;\n'],
		['scripts/lib/desktop-nightly-tests-presentation.mjs', 'export const presentation = true;\n'],
		['scripts/lib/soundscaper-soak-desktop-playwright.mjs', 'export const desktopSoak = true;\n'],
		['scripts/lib/soundscaper-soak-media.mjs', 'export const soakMedia = true;\n'],
		['scripts/lib/soundscaper-soak-playwright.mjs', 'export const soakPlaywright = true;\n'],
		['scripts/lib/soundscaper-soak-scape-custody.mjs', 'export const soakCustody = true;\n'],
		['scripts/lib/soundscaper-soak-workflows.mjs', 'export const soakWorkflows = true;\n'],
		['scripts/collect-m3-longform-editorial-quality.mjs', 'export const collector = true;\n'],
		['scripts/collect-m4-production-parity-quality.mjs', 'export const collector = true;\n'],
		['scripts/collect-m4b2-keyframe-parity-quality.mjs', 'export const collector = true;\n'],
		['scripts/lib/quality-budget-config.mjs', 'export const config = true;\n'],
		['scripts/lib/lightscaper-large-library-diagnostics-v1.ts', await readFile(new URL('../../scripts/lib/lightscaper-large-library-diagnostics-v1.ts', import.meta.url), 'utf8')],
		['scripts/quality-budget-evaluator.mjs', 'export const evaluator = true;\n'],
		['scripts/quality-budget-result.mjs', 'export const result = true;\n'],
		['scripts/verify-quality-budget-result.mjs', 'export const verifier = true;\n'],
		['scripts/lib/m4-production-parity-identity.mjs', 'export const identity = true;\n'],
		['scripts/lib/m4-production-parity-metrics.mjs', 'export const metrics = true;\n'],
		['scripts/lib/m4-production-parity-video-fixture.mjs', 'export const fixture = true;\n'],
		['scripts/lib/m4b2-keyframe-parity-metrics.mjs', 'export const keyframeMetrics = true;\n'],
		['scripts/lib/strict-json-snapshot.mjs', 'export const snapshot = true;\n'],
		['scripts/lib/browser-coverage-profile.mjs', 'export const browserCoverage = true;\n'],
		['scripts/lib/browser-coverage-sites.mjs', await readFile(new URL('../../scripts/lib/browser-coverage-sites.mjs', import.meta.url), 'utf8')],
		['scripts/lib/browser-coverage-cleanup.ts', await readFile(new URL('../../scripts/lib/browser-coverage-cleanup.ts', import.meta.url), 'utf8')],
		['scripts/lib/browser-webassembly-coverage.mjs', 'export const browserWebAssemblyCoverage = true;\n'],
		['scripts/lib/cdp-javascript-coverage.mjs', 'export const cdpJavaScriptCoverage = true;\n'],
		['scripts/lib/browser-dynamic-coverage-sources.mjs', 'export const dynamicCoverage = true;\n'],
		['scripts/lib/browser-ffmpeg-coverage.mjs', 'export const ffmpegCoverage = true;\n'],
		['scripts/lib/browser-service-worker-coverage.mjs', 'export const serviceWorkerCoverage = true;\n'],
		['scripts/lib/browser-target-coverage-state.mjs', 'export const targetCoverageState = true;\n'],
		['scripts/lib/browser-target-source-coverage.mjs', 'export const targetSourceCoverage = true;\n'],
		['scripts/lib/browser-target-coverage.mjs', 'export const targetCoverage = true;\n'],
		['scripts/lib/e2e-coverage-integrity.mjs', 'export const coverageIntegrity = true;\n'],
		['scripts/lib/diagnostic-error-message.ts', await readFile(new URL('../../scripts/lib/diagnostic-error-message.ts', import.meta.url), 'utf8')],
		['scripts/lib/canonical-json.mjs', 'export const canonicalJson = true;\n'],
		['scripts/lib/e2e-mediabunny-dynamic-coverage.mjs', 'export const mediabunnyDynamicCoverage = true;\n'],
		['scripts/lib/e2e-coverage-prefixes.mjs', 'export const coveragePrefix = true;\n'],
		['scripts/lib/e2e-coverage-source-maps.mjs', 'export const sourceMaps = true;\n'],
		['scripts/lib/macro-dynamic-coverage.mjs', 'export const macroCoverage = true;\n'],
		['scripts/lib/navigation-coverage-checkpoint.mjs', 'export const navigationCoverage = true;\n'],
		['scripts/lib/packaged-executable-resource-identity.mjs', 'export const packagedExecutableResourceIdentity = true;\n'],
		['scripts/lib/packaged-webassembly-coverage.mjs', 'export const packagedWebAssemblyCoverage = true;\n'],
		['scripts/lib/browser-product-site-plan.mjs', 'export const sitePlan = true;\n'],
		...await Promise.all(['release-version.ts', 'release-packaging.ts'].map(async name => [`src/common/release/${name}`, await readFile(new URL(`../../src/common/release/${name}`, import.meta.url), 'utf8')])),
		['scripts/lib/product-release-lines.mjs', await readFile(new URL('../../scripts/lib/product-release-lines.mjs', import.meta.url), 'utf8')],
		['scripts/lib/editor-copy-audit-inventory.mjs', await readFile(new URL('../../scripts/lib/editor-copy-audit-inventory.mjs', import.meta.url), 'utf8')],
		['src/common/product-identities.js', await readFile(new URL('../../src/common/product-identities.js', import.meta.url), 'utf8')],
		['config/product-release-lines.json', await readFile(new URL('../../config/product-release-lines.json', import.meta.url), 'utf8')],
		['scripts/lib/build-source-map-relocation.mjs', 'export const relocation = true;\n'],
		['config/ffmpeg-runtime-manifest.json', await readFile(new URL('../../config/ffmpeg-runtime-manifest.json', import.meta.url), 'utf8')],
		['config/ffmpeg-runtime-publication-policy.json', await readFile(new URL('../../config/ffmpeg-runtime-publication-policy.json', import.meta.url), 'utf8')],
		['.wrangler/dual-origin-browser/soundscaper/.browser-product-build.json', `${JSON.stringify({ schemaVersion: 2, productId: 'soundscaper', origin: 'http://127.0.0.1:4332' })}\n`],
		['.wrangler/dual-origin-browser/soundscaper/en/index.html', '<p>Soundscaper reciprocal fixture</p>'],
		['.wrangler/dual-origin-browser/framescaper/.browser-product-build.json', `${JSON.stringify({ schemaVersion: 2, productId: 'framescaper', origin: 'http://127.0.0.1:4333' })}\n`],
		['.wrangler/dual-origin-browser/framescaper/en/index.html', '<p>Framescaper reciprocal fixture</p>'],
		['.wrangler/dual-origin-browser/motionscaper/.browser-product-build.json', `${JSON.stringify({ schemaVersion: 2, productId: 'motionscaper', origin: 'http://127.0.0.1:4334' })}\n`],
		['.wrangler/dual-origin-browser/motionscaper/en/index.html', '<p>Motionscaper peer fixture</p>'],
		['.wrangler/dual-origin-browser/soundscaper-source-maps/app.js.map', '{}\n'],
		['.wrangler/dual-origin-browser/framescaper-source-maps/app.js.map', '{}\n'],
		['.wrangler/dual-origin-browser/motionscaper-source-maps/app.js.map', '{}\n'],
		['handbook/guides/steps.mjs', 'export const steps = true;\n'],
		['handbook/src/content/docs/reference/macro-programs.md', '# Macro programs\n\n```js\nsound.log("fixture");\n```\n'],
		['vendor/audacity-design-system/tokens/src/themes/dark.v2.ts', 'export const darkTheme = {};\n'],
		['vendor/audacity-design-system/tokens/src/themes/light.v2.ts', 'export const lightTheme = {};\n'],
		['vendor/audacity-design-system/components/src/utils/roseus-colormap.ts', 'export const getSpectrogramColor = () => "#010101";\n'],
		['vendor/audacity-design-system/components/src/Slider/native-range-touch-owner.ts', await readFile(new URL('../../vendor/audacity-design-system/components/src/Slider/native-range-touch-owner.ts', import.meta.url), 'utf8')],
		['vendor/audacity-design-system/components/src/Track/track-fade-handle-geometry.ts', await readFile(new URL('../../vendor/audacity-design-system/components/src/Track/track-fade-handle-geometry.ts', import.meta.url), 'utf8')],
		['handbook/guides/soundscaper/volume.mjs', 'export const guide = true;\n'],
		['tests/browser/example.spec.js', 'export const test = true;\n'],
		['tests/browser/dual-origin/framescaper-service-worker.spec.js', 'export const framescaperWorker = true;\n'],
		['tests/electron/local-assistance-models/example.spec.js', 'export const realModels = true;\n'],
		['tests/browser/example.spec.js-snapshots/example-chromium-linux.png', 'png'],
		['tests/browser/AGENTS.md', 'Do not package instructions.\n'],
		['tests/browser/audio-editor-soak-debug.spec.js', 'export const debugSoak = true;\n'],
		['tests/browser/handbook/handbook.spec.js', 'export const handbook = true;\n'],
		['tests/aup3-fixture.js', 'export const fixture = true;\n'],
		['tests/helpers/aup4-database-harness.js', await readFile(new URL('./aup4-database-harness.js', import.meta.url), 'utf8')],
		['tests/helpers/audacity-damaged-overflow-fixture.ts', await readFile(new URL('./audacity-damaged-overflow-fixture.ts', import.meta.url), 'utf8')],
		['tests/helpers/matroska-audio-import-fixture.ts', await readFile(new URL('./matroska-audio-import-fixture.ts', import.meta.url), 'utf8')],
		['tests/helpers/alac-reference.ts', await readFile(new URL('./alac-reference.ts', import.meta.url), 'utf8')],
		['tests/helpers/rex-import-fixture.ts', await readFile(new URL('./rex-import-fixture.ts', import.meta.url), 'utf8')],
		['tests/helpers/png-fixture.mjs', await readFile(new URL('./png-fixture.mjs', import.meta.url), 'utf8')],
		['tests/helpers/translation-catalogs.ts', await readFile(new URL('./translation-catalogs.ts', import.meta.url), 'utf8')],
		['tests/helpers/ses-fixture.ts', await readFile(new URL('./ses-fixture.ts', import.meta.url), 'utf8')],
		...await Promise.all(['video-storage-native-publication-fixture.ts', 'video-storage-opfs-model-fixture.ts'].map(async (file) => [
			`tests/helpers/${file}`, await readFile(new URL(`./${file}`, import.meta.url), 'utf8'),
		])),
		['tests/helpers/lightscaper-current-catalog-companions-fixture.ts', await readFile(new URL('./lightscaper-current-catalog-companions-fixture.ts', import.meta.url), 'utf8')],
		['tests/helpers/lightscaper-current-library-loop-fixture.ts', await readFile(new URL('./lightscaper-current-library-loop-fixture.ts', import.meta.url), 'utf8')],
		['tests/helpers/read-wave-pcm.ts', await readFile(new URL('./read-wave-pcm.ts', import.meta.url), 'utf8')],
		['tests/helpers/read-riff-chunks.ts', await readFile(new URL('./read-riff-chunks.ts', import.meta.url), 'utf8')],
		...await Promise.all(['audacity-large-shortcut-fixture.ts', 'desktop-preload-source.mjs', 'freesound-long-m4a-fixture.ts', 'framescaper-ordinary-animation-fixture.ts', 'framescaper-ordinary-high-precision-image-fixture.ts', 'ordinary-image-resource-fixture.ts', 'interchange-reference.ts', 'interchange-top-clip.ts', 'ordinary-cover-mp3-fixture.ts', 'more200-delivery-selection-fixture.ts', 'more200-legacy-aup-file.ts', 'p3-trim-preview-video.ts', 'native-original-import-fixture.ts', 'next-mastering-region-project.ts', 'next-mix-detector-project.ts', 'next-overlap-ripple-project.ts', 'next-route-ripple-project.ts', 'next-time-preserving-effect-project.ts', 'next-vca-print-project.ts', 'next-zero-crossing-route-project.ts', 'zero-crossing-detector-project.ts', 'ordinary-ogg-opus-fixture.ts', 'ogg-multiplexed-tail-fixture.ts', 'ordinary-tail-m4a-fixture.ts', 'localized-m4a-metadata-fixture.ts', 'surround-vorbis-fixture.ts', 'vorbis-timestamp-fixture.ts', 'vorbis-missing-granule-fixture.ts', 'dolby-native-audio-fixture.ts', 'dts-native-audio-fixture.ts', 'quicktime-pcm-audio-fixture.ts', 'repeated-vorbis-comments-fixture.ts', 'riff-info-length-fixtures.ts', 'os-audio-codec-fixtures.ts', 'round7-speech-preview-bridge.ts', 'round7-warp-drums.ts', 'scape-archive-rewrite.js', 'stored-zip.js', 'single-frame-poster-apng.ts', 'wavpack-import-fixture.ts', 'implicit-sbr-aac-fixture.ts', 'native-wave64-fixture.ts', 'native-nist-fixture.ts', 'native-ircam-fixture.ts', 'native-paf-fixture.ts', 'native-iff16sv-fixture.ts', 'native-voc-fixture.ts', 'native-ape-fixture.ts', 'foreign-scaf-aac-fixture.ts', 'native-quicktime-av-fixture.ts', 'native-video-audio-tail-fixture.ts', 'assert-pcm-samples.ts', 'native-opus-mp4-fixture.ts', 'gapped-opus-mp4-fixture.ts', 'unequal-av-preview-fixture.ts', 'oversized-video-audio-fixture.ts', 'native-ape-metadata-fixture.ts', 'native-amrwb-fixture.ts', 'native-ms-adpcm-fixture.ts', 'native-speex-fixture.ts', 'native-tta-fixture.ts', 'native-sbc-fixture.ts', 'native-mpeg-layer-one-fixture.ts', 'native-sds-fixture.ts', 'opaque-iso-aac-fixture.ts', 'native-g711-odd-wav-fixture.ts', 'low-clock-pcm-fixture.ts', 'next200-aiff-metadata-fixture.ts', 'midi-initial-meter-fixture.ts', 'midi-service-fixture.ts', 'spectrogram-scale-fixture.ts', 'take-fit-project.ts', 'wavpack-speaker-role-fixture.ts', 'dawproject-nested-fade-fixture.ts', 'dawproject-inactive-track-fixture.ts'].map(async (file) => [`tests/helpers/${file}`, await readFile(new URL(`./${file}`, import.meta.url), 'utf8')])),
		['tests/helpers/framescaper-native-sidecar-fixture.ts', await readFile(new URL('./framescaper-native-sidecar-fixture.ts', import.meta.url), 'utf8')],
		['tests/helpers/libsndfile-rifx-fixture.ts', await readFile(new URL('./libsndfile-rifx-fixture.ts', import.meta.url), 'utf8')],
		['tests/helpers/lightscaper-metadata-query-byte-fixture.ts', await readFile(new URL('./lightscaper-metadata-query-byte-fixture.ts', import.meta.url), 'utf8')],
		['tests/helpers/image-metadata-fixtures.ts', await readFile(new URL('./image-metadata-fixtures.ts', import.meta.url), 'utf8')],
		['tests/helpers/lightscaper-metadata-query-native-fixture.ts', await readFile(new URL('./lightscaper-metadata-query-native-fixture.ts', import.meta.url), 'utf8')],
		['tests/helpers/lightscaper-photo-orientation-native-fixture.ts', await readFile(new URL('./lightscaper-photo-orientation-native-fixture.ts', import.meta.url), 'utf8')],
		['tests/helpers/lightscaper-photo-orientation-oracle.ts', await readFile(new URL('./lightscaper-photo-orientation-oracle.ts', import.meta.url), 'utf8')],
		['tests/helpers/lightscaper-catalog-query-fixture.ts', await readFile(new URL('./lightscaper-catalog-query-fixture.ts', import.meta.url), 'utf8')],
		['tests/helpers/lightscaper-library-restore-native-fixture.ts', await readFile(new URL('./lightscaper-library-restore-native-fixture.ts', import.meta.url), 'utf8')],
		['tests/helpers/lightscaper-current-app-fixture.tsx', await readFile(new URL('./lightscaper-current-app-fixture.tsx', import.meta.url), 'utf8')],
		['tests/helpers/image-geometry-native-fixture.ts', await readFile(new URL('./image-geometry-native-fixture.ts', import.meta.url), 'utf8')],
		['tests/helpers/lightscaper-native-scale-seed.ts', await readFile(new URL('./lightscaper-native-scale-seed.ts', import.meta.url), 'utf8')],
		['tests/helpers/global-develop-webgl-native-fixture.ts', await readFile(new URL('./global-develop-webgl-native-fixture.ts', import.meta.url), 'utf8')],
		['tests/helpers/video-noise-reduction-reference.ts', await readFile(new URL('./video-noise-reduction-reference.ts', import.meta.url), 'utf8')],
		['tests/helpers/video-grain-reference.ts', await readFile(new URL('./video-grain-reference.ts', import.meta.url), 'utf8')],
		['tests/helpers/video-dehaze-reference.ts', await readFile(new URL('./video-dehaze-reference.ts', import.meta.url), 'utf8')],
		['tests/helpers/framescaper-global-export-fixture.ts', await readFile(new URL('./framescaper-global-export-fixture.ts', import.meta.url), 'utf8')],
		['tests/helpers/lightscaper-large-library-seed-publication.ts', await readFile(new URL('./lightscaper-large-library-seed-publication.ts', import.meta.url), 'utf8')],
		['tests/helpers/lightscaper-large-library-seed-diagnostic.ts', await readFile(new URL('./lightscaper-large-library-seed-diagnostic.ts', import.meta.url), 'utf8')],
		['tests/helpers/lightscaper-large-library-native-fixture.ts', await readFile(new URL('./lightscaper-large-library-native-fixture.ts', import.meta.url), 'utf8')],
		['tests/helpers/lightscaper-smart-collections-native-fixture.ts', await readFile(new URL('./lightscaper-smart-collections-native-fixture.ts', import.meta.url), 'utf8')],
		['tests/helpers/lightscaper-smart-collections-native-observer.ts', await readFile(new URL('./lightscaper-smart-collections-native-observer.ts', import.meta.url), 'utf8')],
		['tests/helpers/lightscaper-saved-query-native-fixture.ts', await readFile(new URL('./lightscaper-saved-query-native-fixture.ts', import.meta.url), 'utf8')],
		['tests/helpers/lightscaper-saved-query-native-observer.ts', await readFile(new URL('./lightscaper-saved-query-native-observer.ts', import.meta.url), 'utf8')],
		['tests/fixtures/aup4-native-rich.js', 'export const fixture = true;\n'],
		...await Promise.all(NIGHTLY_BROWSER_MEDIA_INPUTS.map(async ({ source }) => [
			source, await readFile(new URL(`../../${source}`, import.meta.url)),
		])),
		['src/common/editor/example.ts', 'export const source = true;\n'],
	]) await writeFixtureFile(repositoryRoot, path, body);

	const packages = new Map([
		['@axe-core/playwright', { dependencies: { 'axe-core': '4.12.1' }, licenses: ['LICENSE'] }],
		['@echogarden/pffft-wasm', { licenses: ['COPYING'] }],
		['axe-core', { licenses: ['LICENSE', 'LICENSE-3RD-PARTY.txt'] }],
		['@ffmpeg/core', {}],
		['@ffmpeg/ffmpeg', { dependencies: { '@ffmpeg/types': '0.12.4' } }],
		['@ffmpeg/types', {}],
		['@fontsource/inter', { licenses: ['LICENSE'],
			files: [...BURN_IN_FONT_FILES, OCR_FIXTURE_FONT_FILE].map((name) => `files/${name}`) }],
		['@noble/hashes', { licenses: ['LICENSE'] }],
		['@playwright/test', { dependencies: { playwright: '1.61.1' }, licenses: ['LICENSE', 'NOTICE'] }],
		['@types/dom-mediacapture-transform', { dependencies: { '@types/dom-webcodecs': '0.1.13' }, licenses: ['LICENSE'] }],
		['@types/dom-webcodecs', { licenses: ['LICENSE'] }],
		['playwright', { dependencies: { 'playwright-core': '1.61.1' }, licenses: ['LICENSE', 'NOTICE', 'ThirdPartyNotices.txt'] }],
		['playwright-core', { licenses: ['LICENSE', 'NOTICE', 'ThirdPartyNotices.txt'] }],
		['@jridgewell/resolve-uri', { licenses: ['LICENSE'] }],
		['@jridgewell/sourcemap-codec', { licenses: ['LICENSE'] }],
		['@jridgewell/trace-mapping', { dependencies: {
			'@jridgewell/resolve-uri': '3.1.2', '@jridgewell/sourcemap-codec': '1.5.5',
		}, licenses: ['LICENSE'] }],
		['@types/istanbul-lib-coverage', { licenses: ['LICENSE'] }],
		['convert-source-map', { licenses: ['LICENSE'] }],
		['v8-to-istanbul', { dependencies: {
			'@jridgewell/trace-mapping': '0.3.31', '@types/istanbul-lib-coverage': '2.0.6', 'convert-source-map': '2.0.0',
		}, licenses: ['LICENSE.txt'] }],
		['@zip.js/zip.js', { licenses: ['LICENSE'] }],
		['js-synthesizer', { licenses: ['LICENSE'] }],
		['libadlmidi-js', { licenses: ['LICENSE'] }],
		// esbuild resolves its compiled binary from an optional per-platform
		// dependency, which the closure walk ignores; staging admits the one the
		// build host installed instead.
		['esbuild', { licenses: ['LICENSE.md'] }],
		['@esbuild/linux-x64', {}],
		['@vitejs/plugin-react', { licenses: ['LICENSE'] }],
		['canvaskit-wasm', { licenses: ['LICENSE'], dependencies: { '@webgpu/types': '0.1.21' } }],
		['@webgpu/types', {}],
		['vite', { licenses: ['LICENSE.md'], dependencies: { rolldown: '1.0.0', lightningcss: '1.0.0' } }],
		['rolldown', { optionalDependencies: { [`@rolldown/binding-${process.platform}-${process.arch}`]: '1.0.0' } }],
		[`@rolldown/binding-${process.platform}-${process.arch}`, { os: [process.platform], cpu: [process.arch] }],
		['lightningcss', { optionalDependencies: { [`lightningcss-${process.platform}-${process.arch}`]: '1.0.0' } }],
		[`lightningcss-${process.platform}-${process.arch}`, { os: [process.platform], cpu: [process.arch] }],
		['react', {}], ['react-dom', { dependencies: { scheduler: '1.0.0' } }], ['scheduler', {}],
		['fflate', { licenses: ['LICENSE'] }],
		['mediabunny', { dependencies: {
			'@types/dom-mediacapture-transform': '0.1.12', '@types/dom-webcodecs': '0.1.13',
		}, licenses: ['LICENSE'] }],
		['midi-file', { licenses: ['LICENSE.md'] }],
		['saxes', { dependencies: { xmlchars: '2.2.0' } }],
		['sql.js', { licenses: ['LICENSE'] }],
		['typescript', { licenses: ['LICENSE.txt', 'ThirdPartyNoticeText.txt'] }],
		['xmlchars', { licenses: ['LICENSE'] }],
	]);
	for (const [name, metadata] of packages) {
		await writeFixturePackage(repositoryRoot, name, metadata);
	}
	await writeFixtureFile(repositoryRoot, 'node_modules/playwright-core/browsers.json', `${JSON.stringify({ browsers: [
		{ name: 'chromium', revision: '101' },
		{ name: 'firefox', revision: '102' },
		{ name: 'webkit', revision: '103' },
		{ name: 'ffmpeg', revision: '104' },
		{ name: 'winldd', revision: '105', installByDefault: false },
	] })}\n`);
	const browserSourceRoot = join(repositoryRoot, 'node_modules/playwright-core/.local-browsers');
	for (const directory of ['chromium-101', 'ffmpeg-104', 'winldd-105']) {
		await writeFixtureFile(browserSourceRoot, `${directory}/INSTALLATION_COMPLETE`, '');
		await writeFixtureFile(browserSourceRoot, `${directory}/bin/runtime`, directory);
	}
	await symlink('bin/runtime', join(browserSourceRoot, 'chromium-101/libalias'));
	const framework = join(browserSourceRoot, 'chromium-101/WebKit.framework');
	await writeFixtureFile(framework, 'Versions/A/WebKit', 'fixture');
	await writeFixtureFile(framework, 'Versions/A/Resources/Info.plist', 'fixture');
	await writeFixtureFile(framework, 'Versions/A/Headers/WebKit.h', 'fixture');
	await writeFixtureFile(framework, 'Versions/A/PrivateHeaders/VideoTarget.h', 'fixture');
	await writeFixtureFile(framework, 'Versions/A/WebKit.tbd', 'fixture');
	for (const hollow of ['Versions/A/Frameworks', 'Versions/A/Modules/nested']) {
		await mkdir(join(framework, hollow), { recursive: true });
	}
	await symlink('A', join(framework, 'Versions/Current'));
	for (const name of ['WebKit', 'Resources', 'Frameworks', 'Modules', 'Headers', 'PrivateHeaders']) {
		await symlink(`Versions/Current/${name}`, join(framework, name));
	}
	await writeFixtureFile(browserSourceRoot, 'chromium-101/Headers/keep.h', 'fixture');
	await writeFixtureFile(browserSourceRoot, 'chromium-101/keep.tbd', 'fixture');
	return { temporaryRoot, repositoryRoot, outputRoot, browserSourceRoot };
}

export async function writeFixturePackage(repositoryRoot, name, metadata) {
	await writeFixtureFile(repositoryRoot, `node_modules/${name}/package.json`, `${JSON.stringify({
		name,
		version: metadata.version ?? '1.0.0',
		...(metadata.dependencies ? { dependencies: metadata.dependencies } : {}),
		...(metadata.optionalDependencies ? { optionalDependencies: metadata.optionalDependencies } : {}),
		...(metadata.os ? { os: metadata.os, cpu: metadata.cpu } : {}),
	})}\n`);
	await writeFixtureFile(repositoryRoot, `node_modules/${name}/index.js`, 'module.exports = {};\n');
	for (const license of metadata.licenses ?? []) {
		await writeFixtureFile(repositoryRoot, `node_modules/${name}/${license}`, `${name} ${license}\n`);
	}
	for (const file of metadata.files ?? []) {
		await writeFixtureFile(repositoryRoot, `node_modules/${name}/${file}`, `${name} ${file}\n`);
	}
}

export async function writeFixtureFile(root, relativePath, body) {
	const path = join(root, relativePath);
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, body);
}

export async function readJson(path) {
	return JSON.parse(await readFile(path, 'utf8'));
}

export async function listStagedPackages(root) {
	const packages = [];
	for (const entry of await readdir(root, { withFileTypes: true })) {
		if (entry.name.startsWith('@')) {
			for (const child of await readdir(join(root, entry.name), { withFileTypes: true })) {
				if ((await lstat(join(root, entry.name, child.name))).isDirectory()) {
					packages.push(`${entry.name}/${child.name}`);
				}
			}
		} else if (entry.isDirectory()) packages.push(entry.name);
	}
	return packages.sort();
}

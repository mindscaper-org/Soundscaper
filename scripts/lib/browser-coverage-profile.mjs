/* SPDX-License-Identifier: AGPL-3.0-only */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import { cleanupCoverage, createCoverageWorkSettlement, drainCoverageWork, releasePageCoverage, withCoverageCleanup } from './browser-coverage-cleanup.ts';
import { sourceMapDirectoryFor } from './build-source-map-relocation.mjs';
import {
	browserFfmpegCoverageContract,
	retainedBrowserFfmpegCoverageScript,
} from './browser-ffmpeg-coverage.mjs';
import { createPlaywrightBrowserServiceWorkerCoverageCollector } from './browser-service-worker-coverage.mjs';
import { createBrowserWebAssemblyAuthenticator } from './browser-webassembly-coverage.mjs';
import {
	attachCdpExecutionContextLifecycle, bankRejectedCdpCoverageWork,
	createCdpJavaScriptCoverageState,
	excludeCdpJavaScriptCoverage,
	isBrowserInternalCdpScript,
	observeCdpScript,
	readCdpScriptSourceUntilTeardown,
	takeCdpJavaScriptCoverage,
} from './cdp-javascript-coverage.mjs';
import {
	excludedBrowserCoverageInstrumentation,
	isUnmappedBrowserSourceMap,
	mergeCapturedBrowserSources,
	needsCapturedBrowserSource,
	retainedBrowserDynamicCoverageScript,
	retainCapturedBrowserSource,
} from './browser-dynamic-coverage-sources.mjs';
import { portableE2ESourceMap } from './e2e-coverage-source-maps.mjs';
import { captureBrowserCoverageObserverRoutes } from './browser-coverage-observer-routes.mjs';
import { assertBuiltLightscaperGpuCoverage } from './browser-gpu-production-coverage.mjs';
import {
	installNavigationCoverageCheckpoints,
	installPageOperationCoverageCheckpoints,
} from './navigation-coverage-checkpoint.mjs';
import { macroDynamicCoverageScript } from './macro-dynamic-coverage.mjs';

const BROWSER_WORKER_TARGET_TYPES = Object.freeze([
	'service_worker',
	'shared_storage_worklet',
	'shared_worker',
	'worker',
	'worklet',
]);

// What the browser suite measures is the same `src/` the Node suite measures, so
// it has to arrive in the same shape: a raw V8 profile with a source-map cache
// beside it, exactly as `NODE_V8_COVERAGE` writes one. Chromium hands Playwright
// coverage for the *bundled* chunk it actually ran, addressed by its served URL;
// this turns that into a profile addressed by the chunk's file path, carrying the
// map that leads back to the sources. `scripts/compact-v8-coverage.mjs` then
// merges those files like any other shard, and the coverage job's c8 report
// remaps them onto `src/...` with `--exclude-after-remap`.
//
// An ordinary entry whose map cannot be found is dropped rather than reported.
// A portable E2E profile retains it under the stable executable URL instead, so
// the artifact inventory can own shipped scripts such as `service-worker.js`.
export const BROWSER_COVERAGE_DIRECTORY = 'coverage/v8-browser';
export const PORTABLE_BROWSER_COVERAGE_URL_PREFIX = 'file:///__soundscaper_e2e__/browser/';

const REPOSITORY_ROOT = resolve(import.meta.dirname, '../..');
const SCRIPT_FILE_PATTERN = /\.m?js$/u;

/** Whether this run was asked to record browser coverage. */
export function browserCoverageRequested(environment = process.env) {
	return environment.SCAPE_BROWSER_COVERAGE === '1';
}

/**
 * Whether this browser can be measured, and was asked to be.
 *
 * Only Chromium exposes the V8 precise-coverage protocol Playwright's
 * `page.coverage` speaks, and an ordinary run must behave exactly as it does
 * today, so both conditions have to hold before anything is instrumented.
 *
 * @param {string} browserName
 * @param {Record<string, string | undefined>} [environment]
 * @returns {boolean}
 */
export function collectsBrowserCoverage(browserName, environment = process.env) {
	return browserName === 'chromium' && browserCoverageRequested(environment);
}

/**
 * The line lengths of a script, as Node records them beside a source map.
 *
 * c8 rebuilds a stand-in for the generated source from these, one dot per
 * character, so only the line boundaries have to be right: they are what turns a
 * V8 byte offset into the line and column the map is keyed by.
 *
 * @param {string} text
 * @returns {number[]}
 */
export function sourceLineLengths(text) {
	const lines = String(text).split('\n');
	if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
	return lines.map((line) => line.length);
}

/**
 * Resolve one served script URL to the built file behind it.
 *
 * @param {string} url the URL Chromium reported the script under
 * @param {Map<string, string>} directoriesByOrigin absolute built directory per origin
 * @returns {{ path: string, directory: string } | null}
 */
export function builtChunkFor(url, directoriesByOrigin) {
	let parsed;
	try {
		parsed = new URL(url);
	} catch {
		// Inline and anonymous scripts have no URL to resolve, and nothing else
		// the page loads belongs to a build this run can map.
		return null;
	}
	const directory = directoriesByOrigin.get(parsed.origin);
	if (directory === undefined) return null;
	const served = decodeURIComponent(parsed.pathname).replace(/^\/+/u, '');
	if (served === '' || !SCRIPT_FILE_PATTERN.test(served)) return null;
	const path = resolve(directory, served);
	if (!path.startsWith(`${directory}${sep}`)) return null;
	return { path, directory };
}

/**
 * The relocated map that belongs to one built chunk.
 *
 * @param {{ path: string, directory: string }} chunk
 * @returns {string}
 */
export function sourceMapPathFor(chunk) {
	return resolve(sourceMapDirectoryFor(chunk.directory), `${basename(chunk.path)}.map`);
}

/**
 * Turn Playwright's coverage entries into one raw V8 profile.
 *
 * @param {Array<{ url: string, scriptId?: string, source?: string, functions?: unknown[] }>} entries
 * @param {(url: string, source?: string) => {
 *   path: string,
 *   coverageUrl?: string,
 *   retainSource?: boolean,
 *   sourceMap?: object,
 *   source?: string,
 * } | null} resolveScript
 * @returns {{
 *   result: Array<{ scriptId: string, url: string, functions: unknown[] }>,
 *   'script-source-cache': Record<string, string>,
 *   'source-map-cache': Record<string, object>,
 * }}
 */
export function browserCoverageProfile(entries, resolveScript) {
	const result = [];
	/** @type {Record<string, string>} */
	const scriptSourceCache = Object.create(null);
	/** @type {Record<string, object>} */
	const sourceMapCache = Object.create(null);
	for (const entry of entries) {
		const resolved = resolveScript(entry.url, entry.source);
		if (!resolved) continue;
		const url = resolved.coverageUrl ?? pathToFileURL(resolved.path).href;
		result.push({
			scriptId: String(entry.scriptId ?? result.length),
			url,
			functions: entry.functions ?? [],
		});
		if (resolved.retainSource === true) {
			const source = entry.source ?? resolved.source;
			if (typeof source !== 'string') {
				throw new Error(`Browser coverage captured no source bytes for ${entry.url}.`);
			}
			const previous = scriptSourceCache[url];
			if (previous !== undefined && previous !== source) {
				throw new Error(`Browser coverage captured conflicting source bytes for ${entry.url}.`);
			}
			scriptSourceCache[url] = source;
		}
		if (resolved.sourceMap === undefined || url in sourceMapCache) continue;
		sourceMapCache[url] = {
			lineLengths: sourceLineLengths(entry.source ?? resolved.source ?? ''),
			data: resolved.sourceMap,
			url: null,
		};
	}
	return { result, 'script-source-cache': scriptSourceCache, 'source-map-cache': sourceMapCache };
}

/**
 * Drop the maps a previous profile from this worker already carried.
 *
 * Every test writes its own profile, and a map for a bundled chunk is megabytes,
 * so repeating it once per test would cost more disk than the coverage is worth.
 * Compaction merges the source-map caches of every profile in the directory, so
 * one copy anywhere in the run is one copy everywhere.
 *
 * @param {{ result: object[], 'source-map-cache': Record<string, object> }} profile
 * @param {Set<string>} alreadyWritten mutated with the maps this profile keeps
 */
export function withoutRepeatedSourceMaps(profile, alreadyWritten) {
	/** @type {Record<string, object>} */
	const sourceMapCache = Object.create(null);
	for (const [url, entry] of Object.entries(profile['source-map-cache'])) {
		if (alreadyWritten.has(url)) continue;
		alreadyWritten.add(url);
		sourceMapCache[url] = entry;
	}
	return {
		result: profile.result,
		'script-source-cache': profile['script-source-cache'] ?? {},
		'source-map-cache': sourceMapCache,
	};
}

/**
 * The collector one browser test runs behind, or null when the run wants none.
 *
 * @param {{
 *   browserName: string,
 *   environment?: Record<string, string | undefined>,
 *   sites?: Array<{ origin: string, outputDirectory: string, productId: 'framescaper' | 'soundscaper' | 'lightscaper' | 'motionscaper' }>,
 *   repositoryRoot?: string,
 *   coverageDirectory?: string,
 *   scripts?: Map<string, { path: string, coverageUrl?: string, sourceMap?: object, source?: string } | null>,
 *   observerOwner?: object | null,
 * }} options
 */
export function createBrowserCoverageCollector({
	browserName,
	environment = process.env,
	sites,
	repositoryRoot = REPOSITORY_ROOT,
	coverageDirectory = resolve(repositoryRoot, BROWSER_COVERAGE_DIRECTORY),
	scripts = new Map(), observerOwner = null,
}) {
	if (!collectsBrowserCoverage(browserName, environment)) return null;
	const observer = captureBrowserCoverageObserverRoutes(observerOwner);
	const ffmpegCoverage = browserFfmpegCoverageContract(repositoryRoot);
	const configuredDirectory = environment.SCAPE_BROWSER_COVERAGE_DIRECTORY;
	if (configuredDirectory !== undefined) {
		if (!isAbsolute(configuredDirectory)) {
			throw new TypeError('SCAPE_BROWSER_COVERAGE_DIRECTORY must be absolute.');
		}
		coverageDirectory = configuredDirectory;
	}
	const configuredSites = parseCoverageSites(environment.SCAPE_BROWSER_COVERAGE_SITES);
	const authenticateWebAssembly = createBrowserWebAssemblyAuthenticator({ ffmpegCoverage, repositoryRoot, sites: configuredSites ?? sites ?? [] });
	const directoriesByOrigin = new Map(
		(configuredSites ?? sites ?? []).map((site) => [site.origin, resolve(repositoryRoot, site.outputDirectory)]),
	);
	const portableProductsByOrigin = new Map(
		(configuredSites?.map((site) => [site.origin, site.productId]) ?? []),
	);
	const observerOutput = observer ? directoriesByOrigin.get(observer.origin) : null;
	if (observer && !(configuredSites ?? sites ?? []).some(site => site.productId === 'lightscaper' && site.origin === observer.origin)) throw new Error('GPU observer requires its actual Light build origin.');
	const started = new Set();
	const recorders = new Map();
	const pending = [];
	let workerCollector = null;
	let workerCollectorStart = null;
	let attachedContext = null, finished = false, workerCollected = false;
	const settle = createCoverageWorkSettlement(pending);

	function start(page) {
		if (finished || started.has(page) || typeof page.context !== 'function') return;
		started.add(page);
		// The page event fires while Playwright is still building the fixture, so
		// the promise is banked rather than awaited: `settle` is what the test
		// waits on before it navigates, and `collect` before it stops.
		pending.push(startRecording(page).catch((error) => {
			started.delete(page);
			if (!page.isClosed()) throw error;
		}));
	}

	async function startRecording(page) {
		const session = await page.context().newCDPSession(page);
		const pendingSources = new Set();
		const recorder = {
			active: true, page,
			cdpState: createCdpJavaScriptCoverageState({ authenticateWebAssembly }),
			navigationCheckpoints: null,
			pageOperationCheckpoints: null,
			session,
			sources: new Map(),
			taken: [],
		};
		recorders.set(page, recorder);
		attachCdpExecutionContextLifecycle({
			onFailure: (error) => bankRejectedCdpCoverageWork(pending, error), session,
			state: recorder.cdpState,
		});
		session.on('Debugger.scriptParsed', (event) => {
			if (!recorder.active) return;
			const { scriptId, url } = event;
			let sourceRead = observeCdpScript({ event, session, state: recorder.cdpState });
			if (sourceRead === null) {
				if (isBrowserInternalCdpScript(event)) {
					excludeCdpJavaScriptCoverage(recorder.cdpState, scriptId);
					return;
				}
				if (!observer?.captures(url) && !needsCapturedBrowserSource(url, directoriesByOrigin)) return;
				sourceRead = readCdpScriptSourceUntilTeardown({
					isActive: () => recorder.active && !page.isClosed(), scriptId, session,
				}).then((response) => {
					if (recorder.active && response !== null) retainCapturedBrowserSource(recorder.sources, url, response.scriptSource);
				});
			}
			const work = sourceRead.finally(() => { pendingSources.delete(work); });
			pendingSources.add(work);
			pending.push(work);
		});
		// Counted block coverage preserves the parent/child execution relation that
		// the source-derived E2E denominator uses to reject omitted branch ranges.
		// A document that navigates away is paused and drained before
		// Chromium clears its old execution context; waiting for the cleared event
		// loses both that page's ranges and any dedicated worker it owned.
		await session.send('Profiler.enable');
		await session.send('Runtime.enable');
		await session.send('Page.enable');
		await session.send('Debugger.enable');
		await session.send('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
		recorder.navigationCheckpoints = await installNavigationCoverageCheckpoints({
			checkpoint: (reason) => checkpointRecorder(recorder, reason),
			session,
		});
		recorder.pageOperationCheckpoints = installPageOperationCoverageCheckpoints({
			checkpoint: async () => {
				await checkpointRecorder(recorder);
				// Navigation and close can invalidate script IDs before source reads finish.
				while (pendingSources.size > 0) await Promise.all(pendingSources);
			},
			page,
		});
	}

	async function checkpointRecorder(recorder, reason) {
		const coverage = takeCdpJavaScriptCoverage(recorder.session, recorder.cdpState);
		await drainCoverageWork([
			coverage,
			workerCollectorStart?.then(() => workerCollector?.checkpoint({
				releaseWorklets: reason === 'audio-context-close',
			})) ?? Promise.resolve(),
		]);
		recorder.taken.push(...await coverage);
	}

	async function resolveScript(url, source) {
		if (observer?.attest(url, source)) return null;
		if (excludedBrowserCoverageInstrumentation(url, source)) return null;
		const dynamic = macroDynamicCoverageScript({ repositoryRoot, source, url });
		if (dynamic !== null) return { ...dynamic, retainSource: true };
		const ffmpeg = retainedBrowserFfmpegCoverageScript(url, source, ffmpegCoverage);
		if (ffmpeg !== null) return ffmpeg;
		const retainedDynamic = retainedBrowserDynamicCoverageScript(url, source);
		if (retainedDynamic !== null) return retainedDynamic;
		if (scripts.has(url)) return scripts.get(url) ?? null;
		const chunk = builtChunkFor(url, directoriesByOrigin);
		const origin = originOf(url);
		const productId = origin === null ? undefined : portableProductsByOrigin.get(origin);
		const resolved = chunk === null ? null : await readSourceMap(chunk, {
			repositoryRoot,
			productId,
		});
		if (resolved === null && portableProductsByOrigin.size > 0 && url !== '') {
			throw new Error(`Browser coverage captured an unapproved dynamic script ${url}.`);
		}
		scripts.set(url, resolved);
		return resolved;
	}

	return {
		/** Start coverage on every page this context has or will open. */
		attach(context) {
			if (workerCollectorStart !== null) throw new Error('Browser coverage was already attached.');
			attachedContext = context;
			workerCollectorStart = createPlaywrightBrowserServiceWorkerCoverageCollector({
				authenticateWebAssembly,
				browser: context.browser?.(),
				captureSource: (url) => observer?.captures(url) || needsCapturedBrowserSource(url, directoriesByOrigin),
				keepUrl: (url) => typeof url === 'string' && url !== '',
				targetTypes: BROWSER_WORKER_TARGET_TYPES,
			}).then(async (collector) => {
				workerCollector = collector;
				await collector.start();
			});
			pending.push(workerCollectorStart);
			for (const page of context.pages()) start(page);
			context.on('page', start);
		},
		/** Wait for every started page to actually be recording. */
		settle,
		/**
		 * Stop every page, and write what they recorded.
		 *
		 * @param {string} label a readable stem for the profile's file name
		 * @param {Set<string>} alreadyWritten maps this worker has already written
		 * @param {{status?: string, errors?: readonly unknown[], project?: {name?: string}}} [testInfo] actual fixture outcome; absent stays strict
		 * @returns {Promise<string | null>} the profile written, if any
		 */
		async collect(label, alreadyWritten, testInfo) {
			finished = true;
			attachedContext?.off?.('page', start);
			attachedContext = null;
			await settle();
			const entries = [];
			const capturedSources = new Map();
			await withCoverageCleanup(async () => {
				await settle();
				for (const page of started) {
					const recorder = recorders.get(page);
					if (!recorder) continue;
					await recorder.navigationCheckpoints?.settle();
					recorder.pageOperationCheckpoints?.dispose();
					entries.push(...recorder.taken);
					mergeCapturedBrowserSources(capturedSources, recorder.sources);
					const pageClosed = page.isClosed();
					if (pageClosed) continue;
					try {
						entries.push(...await stopRecording(recorder));
					} catch (error) {
						// A page the test closed on its way out has nothing left to
						// report; anything else is a real failure to record.
						if (!page.isClosed()) throw error;
					}
				}
				if (workerCollector !== null) {
					workerCollected = true;
					const capture = await workerCollector.collect();
					entries.push(...capture.entries);
					mergeCapturedBrowserSources(capturedSources, capture.sources);
				}
				await settle();
			}, async () => {
				try {
					await cleanupCoverage([
						...[...recorders.values()].map(recorder => () => releasePageCoverage(recorder)),
						() => workerCollector !== null && !workerCollected ? workerCollector.collect() : undefined,
						() => drainCoverageWork(pending),
					]);
				} finally { started.clear(); recorders.clear(); }
			});

			for (const entry of entries) {
				const captured = capturedSources.get(entry.url);
				if (captured !== undefined) entry.source = captured;
				const resolved = await resolveScript(entry.url, entry.source);
				if (resolved !== null && resolved.source === undefined && typeof entry.source !== 'string') {
					resolved.source = await readFile(resolved.path, 'utf8');
				}
			}
			const observedUrls = new Set(entries.map(({ url }) => url));
			for (const [url, source] of capturedSources) {
				if (observedUrls.has(url)) continue;
				const resolved = await resolveScript(url, source);
				if (resolved !== null) {
					throw new Error(`Browser coverage captured source bytes without a V8 entry for ${url}.`);
				}
			}
			const profile = browserCoverageProfile(entries, (url, source) => {
				if (observer?.attest(url, source)) return null;
				if (excludedBrowserCoverageInstrumentation(url, source)) return null;
				const dynamic = macroDynamicCoverageScript({ repositoryRoot, source, url });
				if (dynamic !== null) return { ...dynamic, retainSource: true };
				return retainedBrowserFfmpegCoverageScript(url, source, ffmpegCoverage)
					?? retainedBrowserDynamicCoverageScript(url, source) ?? scripts.get(url) ?? null;
			});
			const exclusions = observer?.complete();
			const skipped = exclusions?.length === 0 && testInfo?.status === 'skipped' && Array.isArray(testInfo.errors)
				&& testInfo.errors.length === 0 && testInfo.project?.name === 'chromium';
			const observerEvidence = observer ? { exclusions,
				production: skipped ? null : await assertBuiltLightscaperGpuCoverage(profile, { repositoryRoot, outputDirectory: observerOutput }) } : null;
			if (profile.result.length === 0) return null;

			const file = resolve(coverageDirectory, `${profileFileStem(label)}-${randomUUID()}.json`);
			await mkdir(coverageDirectory, { recursive: true });
			const retained = withoutRepeatedSourceMaps(profile, alreadyWritten);
			if (observerEvidence) Object.assign(retained, { 'test-only-observer-exclusions': observerEvidence.exclusions, 'built-gpu-execution': observerEvidence.production });
			if (skipped) Object.assign(retained, { 'built-gpu-qualification-skipped': { status: 'skipped', project: 'chromium' } });
			await writeFile(file, JSON.stringify(retained));
			return file;
		},
	};
}

function parseCoverageSites(serialized) {
	if (serialized === undefined) return null;
	let sites;
	try { sites = JSON.parse(serialized); }
	catch (error) {
		throw new TypeError('SCAPE_BROWSER_COVERAGE_SITES must be valid JSON.', { cause: error });
	}
	if (!Array.isArray(sites) || sites.length === 0) {
		throw new TypeError('SCAPE_BROWSER_COVERAGE_SITES must name at least one site.');
	}
	const origins = new Set();
	for (const site of sites) {
		if (!site || typeof site !== 'object' || Array.isArray(site)
			|| typeof site.productId !== 'string' || !/^[a-z][a-z0-9-]*$/u.test(site.productId)
			|| typeof site.origin !== 'string' || new URL(site.origin).origin !== site.origin
			|| typeof site.outputDirectory !== 'string' || !isAbsolute(site.outputDirectory)) {
			throw new TypeError('SCAPE_BROWSER_COVERAGE_SITES contains an invalid site.');
		}
		if (origins.has(site.origin)) {
			throw new TypeError('SCAPE_BROWSER_COVERAGE_SITES contains a duplicate origin.');
		}
		origins.add(site.origin);
	}
	return sites;
}

async function stopRecording(recorder) {
	return withCoverageCleanup(
		() => takeCdpJavaScriptCoverage(recorder.session, recorder.cdpState),
		() => releasePageCoverage(recorder),
	);
}

async function readSourceMap(chunk, { repositoryRoot, productId }) {
	let text;
	try {
		text = await readFile(sourceMapPathFor(chunk), 'utf8');
	} catch {
		// A build made without SCAPE_BUILD_SOURCE_MAPS=1 has no maps at all, and a
		// script served from outside the build has none either. Neither is an
		// error. Ordinary coverage drops it; portable E2E coverage retains the
		// executable itself so its inventory can still require an exact hit.
		return productId === undefined ? null : {
			path: chunk.path,
			coverageUrl: portableCoverageUrl(chunk, productId),
		};
	}
	const parsed = JSON.parse(text);
	if (isUnmappedBrowserSourceMap(parsed)) {
		return productId === undefined ? null : {
			path: chunk.path,
			coverageUrl: portableCoverageUrl(chunk, productId),
		};
	}
	const sourceMap = productId === undefined ? parsed : await portableE2ESourceMap(parsed, repositoryRoot);
	return {
		path: chunk.path,
		...(productId === undefined ? {} : { coverageUrl: portableCoverageUrl(chunk, productId) }),
		sourceMap,
	};
}

function portableCoverageUrl(chunk, productId) {
	const served = relative(chunk.directory, chunk.path).split(sep).map(encodeURIComponent).join('/');
	return `${PORTABLE_BROWSER_COVERAGE_URL_PREFIX}${productId}/${served}`;
}

function originOf(url) {
	try { return new URL(url).origin; } catch { return null; }
}

function profileFileStem(label) {
	const stem = String(label).replaceAll(/[^A-Za-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 80);
	return stem === '' ? 'browser' : stem.toLowerCase();
}

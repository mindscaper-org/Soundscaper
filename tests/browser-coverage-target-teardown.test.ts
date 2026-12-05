/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { createBrowserCoverageCollector } from '../scripts/lib/browser-coverage-profile.mjs';

const ORIGIN = 'http://127.0.0.1:4322';

test('a closed page makes only its rejected pending source read irrelevant', async () => {
	const source = deferred();
	const target = fakeTarget('soundscaper-transient://page.js', source.promise);
	const collector = coverageCollector();
	assert.ok(collector);
	collector.attach(target.context);
	await target.sourceRequested;
	target.close();
	const collection = collector.collect('closed page source read', new Set());
	source.reject(new Error('Protocol error: target page, context or browser has been closed'));
	assert.equal(await collection, null);
});

test('a live page source-read rejection still fails coverage closed', async () => {
	const source = deferred();
	const target = fakeTarget('soundscaper-live://page.js', source.promise);
	const collector = coverageCollector();
	assert.ok(collector);
	collector.attach(target.context);
	await target.sourceRequested;
	const collection = collector.collect('live page source read', new Set());
	source.reject(new Error('live source capture failed'));
	await assert.rejects(collection, /live source capture failed/u);
});

test('a coverage checkpoint drains the current page source reads before closing it', async () => {
	const source = deferred();
	const target = fakeTarget('soundscaper-transient://page.js', source.promise);
	const collector = coverageCollector();
	assert.ok(collector);
	collector.attach(target.context);
	await target.sourceRequested;
	await setImmediate(); // Let the fake session finish installing the page-operation hook.
	const closing = target.page.close();
	await target.checkpointRequested;
	await setImmediate();
	const closedBeforeSourceRead = target.page.isClosed();
	source.resolve({ scriptSource: 'popup fixture' });
	await closing;
	await collector.settle();
	assert.equal(closedBeforeSourceRead, false);
	assert.equal(target.page.isClosed(), true);
});

test('a live page can retire a script before CDP reads it if no coverage entry remains', async () => {
	const source = deferred();
	const target = fakeTarget('soundscaper-retired://page.js', source.promise);
	const collector = coverageCollector({ portable: true });
	assert.ok(collector);
	collector.attach(target.context);
	await target.sourceRequested;
	const collection = collector.collect('retired page script', new Set());
	source.reject(new Error('Protocol error (Debugger.getScriptSource): No script for id: script'));
	assert.equal(await collection, null);
});

test('coverage for a retired dynamic script still requires authenticated source bytes', async () => {
	const url = 'soundscaper-retired://page.js';
	const source = deferred();
	const target = fakeTarget(url, source.promise, [coverage(url)]);
	const collector = coverageCollector({ portable: true });
	assert.ok(collector);
	collector.attach(target.context);
	await target.sourceRequested;
	const collection = collector.collect('retired script with coverage', new Set());
	source.reject(new Error('Protocol error (Debugger.getScriptSource): No script for id: script'));
	await assert.rejects(collection, /unapproved dynamic script soundscaper-retired:/u);
});

test('portable collection excludes browser-internal profiles before dynamic admission', async () => {
	const url = 'chrome-error://chromewebdata/';
	const target = fakeTarget(url, Promise.resolve({ scriptSource: 'browser-owned' }), [coverage(url)]);
	const collector = coverageCollector({ portable: true });
	assert.ok(collector);
	collector.attach(target.context);
	await collector.settle();
	assert.equal(await collector.collect('browser error page', new Set()), null);
	assert.equal(target.sourceReadCount(), 0);
});

test('an application sourceURL cannot masquerade as a browser-internal profile', async () => {
	const url = 'chrome-error://chromewebdata/';
	const target = fakeTarget(url, Promise.resolve({ scriptSource: 'application-owned' }), [coverage(url)], true);
	const collector = coverageCollector({ portable: true });
	assert.ok(collector);
	collector.attach(target.context);
	await assert.rejects(
		collector.collect('spoofed browser error page', new Set()),
		/unapproved dynamic script chrome-error:\/\/chromewebdata\//u,
	);
	assert.equal(target.sourceReadCount(), 1);
});

test('an authored about:srcdoc script is captured and rejected rather than hidden', async () => {
	const url = 'about:srcdoc';
	const target = fakeTarget(url, Promise.resolve({ scriptSource: 'globalThis.authored = true;' }), [coverage(url)]);
	const collector = coverageCollector({ portable: true });
	assert.ok(collector);
	collector.attach(target.context);
	await assert.rejects(
		collector.collect('authored srcdoc', new Set()),
		/unapproved dynamic script about:srcdoc/u,
	);
	assert.equal(target.sourceReadCount(), 1);
});

function coverageCollector({ portable = false } = {}) {
	const site = { origin: ORIGIN, outputDirectory: process.cwd(), productId: 'soundscaper' as const };
	return createBrowserCoverageCollector({
		browserName: 'chromium',
		environment: {
			SCAPE_BROWSER_COVERAGE: '1',
			...(portable ? { SCAPE_BROWSER_COVERAGE_SITES: JSON.stringify([site]) } : {}),
		},
		sites: [site],
	});
}

function fakeTarget(
	url: string,
	sourceReply: Promise<unknown>,
	finalCoverage: unknown[] = [],
	hasSourceURL = false,
) {
	let closed = false;
	let resolveSourceRequested!: () => void;
	let sourceReads = 0;
	const sourceRequested = new Promise<void>((resolve) => { resolveSourceRequested = resolve; });
	const checkpoint = deferred();
	const session = Object.assign(new EventEmitter(), {
		async detach() {},
		async send(method: string) {
			if (method === 'Debugger.enable') queueMicrotask(() => {
				session.emit('Debugger.scriptParsed', { hasSourceURL, scriptId: 'script', url });
			});
			if (method === 'Debugger.getScriptSource') {
				sourceReads += 1;
				resolveSourceRequested();
				return sourceReply;
			}
			if (method === 'Profiler.takePreciseCoverage') {
				checkpoint.resolve(undefined);
				return { result: finalCoverage };
			}
			return {};
		},
	});
	const browserRoot = Object.assign(new EventEmitter(), {
		createChildSession() { throw new Error('No worker target expected.'); },
	});
	const browserImplementation = Object.assign(new EventEmitter(), { _session: browserRoot });
	const browser = {
		_connection: { toImpl: () => browserImplementation },
		async newBrowserCDPSession() {},
	};
	const page = { context: () => context, isClosed: () => closed, async close() { closed = true; } };
	const context = {
		browser: () => browser,
		newCDPSession: async () => session,
		on() {},
		pages: () => [page],
	};
	return {
		close: () => { closed = true; },
		context,
		page,
		checkpointRequested: checkpoint.promise,
		sourceReadCount: () => sourceReads,
		sourceRequested,
	};
}

function coverage(url: string) {
	return {
		functions: [{
			functionName: '',
			isBlockCoverage: true,
			ranges: [{ count: 1, endOffset: 1, startOffset: 0 }],
		}],
		scriptId: 'script',
		url,
	};
}

function deferred() {
	let reject!: (error: Error) => void;
	let resolve!: (value: unknown) => void;
	const promise = new Promise((resolvePromise, rejectPromise) => {
		reject = rejectPromise;
		resolve = resolvePromise;
	});
	return { promise, reject, resolve };
}

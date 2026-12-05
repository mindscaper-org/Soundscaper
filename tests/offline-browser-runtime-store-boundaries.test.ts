/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
	BROWSER_FFMPEG_RUNTIME_CACHE_PREFIX,
	createBrowserFfmpegRuntimeStore,
} from '../src/common/offline/browser-runtime-store.ts';
import {
	install,
	MemoryCacheStorage,
	MemoryLockManager,
	release,
	runtimeBodyForFile,
	runtimeResponse,
	sequence,
	stagedTransaction,
	STREAM_CACHE_PROBE_SUFFIX,
} from './helpers/offline-browser-runtime-store-fixture.ts';

test('malformed runtime release metadata is rejected before touching CacheStorage', async () => {
	const cacheStorage = new MemoryCacheStorage();
	const candidate = release('a');
	const files = candidate.files;
	const extraField = { ...candidate, extra: true };
	const wrongPrototype = { ...candidate };
	Object.setPrototypeOf(wrongPrototype, null);
	const store = createBrowserFfmpegRuntimeStore({
		cacheStorage,
		lockManager: new MemoryLockManager(),
		origin: 'https://soundscaper.org',
		randomUUID: () => 'invalid/candidate',
	});

	for (const [invalid, expected] of [
		[wrongPrototype, /must be a plain object/u],
		[extraField, /unknown or missing fields/u],
		[{ ...candidate, releaseId: 'invalid' }, /releaseId is invalid/u],
		[{ ...candidate, manifestSha256: 'b'.repeat(64) }, /manifest digest disagrees with its release ID/u],
		[{ ...candidate, files: [] }, /file inventory is invalid/u],
		[{ ...candidate, files: [{ ...files[0]!, url: 'https://example.test/ffmpeg-core.js' }, files[1]!] }, /identity is invalid/u],
		[candidate, /candidate identifier is invalid/u],
	] as const) {
		await assert.rejects(store.begin(invalid), expected);
	}
	assert.deepEqual(cacheStorage.events, []);
});

test('a failed candidate open releases its Web Lock for staging to retry', { timeout: 5000 }, async () => {
	const cacheStorage = new MemoryCacheStorage();
	const open = cacheStorage.open.bind(cacheStorage);
	const failure = new Error('cache could not be opened');
	let shouldFail = true;
	cacheStorage.open = async (name) => {
		if (shouldFail) throw failure;
		return open(name);
	};
	const store = createBrowserFfmpegRuntimeStore({
		cacheStorage,
		lockManager: new MemoryLockManager(),
		origin: 'https://soundscaper.org',
		randomUUID: () => 'retry-candidate',
	});
	const candidate = release('c');
	await assert.rejects(store.begin(candidate), (error: unknown) => error === failure);
	shouldFail = false;
	await install(store, candidate);
	assert.equal((await store.readActive())?.releaseId, candidate.releaseId);
});

test('a bad stream probe readback falls back to bounded staging and refuses invalid responses', async () => {
	const cacheStorage = new MemoryCacheStorage();
	const open = cacheStorage.open.bind(cacheStorage);
	cacheStorage.open = async (name) => {
		const cache = await open(name);
		const match = cache.match.bind(cache);
		cache.match = async (input) => String(input).endsWith(STREAM_CACHE_PROBE_SUFFIX)
			? new Response('wrong probe response')
			: match(input);
		return cache;
	};
	const store = createBrowserFfmpegRuntimeStore({
		cacheStorage,
		lockManager: new MemoryLockManager(),
		origin: 'https://soundscaper.org',
		randomUUID: () => 'fallback-invalid-body',
	});
	const candidate = release('d');
	const transaction = await store.begin(candidate);
	const file = candidate.files[0]!;
	await assert.rejects(transaction.put(file, new Response('wrong headers')), /staged response is invalid/u);

	const emptyChunk = new Response(new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(new Uint8Array());
			controller.close();
		},
	}), { headers: runtimeResponse(file).headers });
	await assert.rejects(transaction.put(file, emptyChunk), /invalid response chunk/u);

	const truncated = runtimeBodyForFile(file).subarray(0, file.byteLength - 1);
	await assert.rejects(transaction.put(file, runtimeResponse(file, truncated)), /body ended at/u);
	await transaction.rollback();
	assert.deepEqual(cacheStorage.keysSync(), []);
});

test('cached runtime read errors or impossible body lengths fall back to the retained release', async () => {
	const cacheStorage = new MemoryCacheStorage();
	const store = createBrowserFfmpegRuntimeStore({
		cacheStorage,
		lockManager: new MemoryLockManager(),
		origin: 'https://soundscaper.org',
		randomUUID: sequence('retained-runtime', 'corrupt-active-runtime'),
	});
	const prior = release('e');
	const current = release('f');
	await install(store, prior);
	await install(store, current);
	const file = current.files[0]!;
	const currentCache = cacheStorage.caches.get(`${BROWSER_FFMPEG_RUNTIME_CACHE_PREFIX}${current.releaseId}`)!;
	const match = currentCache.match.bind(currentCache);

	for (const invalidBody of [
		new ReadableStream<Uint8Array>({
			start(controller) { controller.enqueue(new Uint8Array()); controller.close(); },
		}),
		new ReadableStream<Uint8Array>({
			start(controller) { controller.enqueue(new Uint8Array(file.byteLength + 1)); controller.close(); },
		}),
		new ReadableStream<Uint8Array>({
			pull(controller) { controller.error(new Error('cached runtime read failed')); },
		}),
	]) {
		currentCache.match = async (input) => String(input) === file.url
			? new Response(invalidBody, { headers: runtimeResponse(file).headers })
			: match(input);
		assert.equal((await store.readActive())?.releaseId, prior.releaseId);
	}
});

test('reactivating the retained release reuses its verified cache and keeps the preceding release', async () => {
	const cacheStorage = new MemoryCacheStorage();
	const store = createBrowserFfmpegRuntimeStore({
		cacheStorage,
		lockManager: new MemoryLockManager(),
		origin: 'https://soundscaper.org',
		randomUUID: sequence('initial-runtime', 'latest-runtime', 'reactivate-initial'),
	});
	const prior = release('a');
	const current = release('b');
	await install(store, prior);
	await install(store, current);
	const transaction = await stagedTransaction(store, prior);

	cacheStorage.events.length = 0;
	await transaction.commit();
	assert.equal((await store.readActive())?.releaseId, prior.releaseId);
	const priorCache = `${BROWSER_FFMPEG_RUNTIME_CACHE_PREFIX}${prior.releaseId}`;
	assert.equal(cacheStorage.events.some((event) => event.includes(priorCache)), false);

	const file = prior.files[0]!;
	cacheStorage.replaceEntry(file.url, runtimeResponse(file, new Uint8Array(file.byteLength)));
	assert.equal((await store.readActive())?.releaseId, current.releaseId);
});

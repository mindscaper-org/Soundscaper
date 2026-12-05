/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
	installLatestFfmpegRuntime,
	type VerifiedRuntimeStore,
} from '../src/common/offline/ffmpeg-runtime-cache.ts';
import {
	MemoryRuntimeStore,
	previousRelease,
	RUNTIME_ROOT,
	runtimeFixture,
} from './helpers/offline-ffmpeg-runtime-cache-fixture.ts';

test('a complete digest-verified runtime becomes active only after every staged file settles', async () => {
	const fixture = runtimeFixture();
	const store = new MemoryRuntimeStore();
	const progress: Array<Readonly<{ completedBytes: number; totalBytes: number }>> = [];

	const result = await installLatestFfmpegRuntime({
		pointerUrl: `${RUNTIME_ROOT}latest.json`,
		fetchImpl: fixture.fetch,
		store,
		onProgress: (value) => progress.push(value),
	});

	assert.equal(result.status, 'installed');
	assert.equal(result.release.releaseId, fixture.release.releaseId);
	assert.deepEqual(store.events, [
		`begin:${fixture.release.releaseId}`,
		'put:ffmpeg-core.js',
		'put:ffmpeg-core.wasm',
		`commit:${fixture.release.releaseId}`,
	]);
	assert.equal(store.active?.releaseId, fixture.release.releaseId);
	assert.deepEqual([...store.activeFiles.keys()], ['ffmpeg-core.js', 'ffmpeg-core.wasm']);
	assert.deepEqual(progress.at(-1), {
		completedBytes: fixture.totalRuntimeBytes,
		totalBytes: fixture.totalRuntimeBytes,
	});
});

test('encoded pointer, manifest, and runtime wire lengths do not replace decoded verification', async () => {
	const fixture = runtimeFixture();
	const store = new MemoryRuntimeStore();
	const fetchImpl = encodedFetch(fixture.fetch, (url, decodedBytes) => {
		if (url.endsWith('/latest.json')) return 2 * 1024 * 1024;
		if (url.endsWith('/manifest.json')) return decodedBytes + 17;
		return decodedBytes + 23;
	});

	const result = await installLatestFfmpegRuntime({
		pointerUrl: `${RUNTIME_ROOT}latest.json`,
		fetchImpl,
		store,
	});

	assert.equal(result.status, 'installed');
	assert.equal(store.active?.releaseId, fixture.release.releaseId);
	assert.deepEqual(store.cachedResponseHeaders, new Map([
		['ffmpeg-core.js', {
			contentEncoding: null,
			contentLength: String(fixture.release.files[0]?.byteLength),
			contentType: 'text/javascript; charset=utf-8',
		}],
		['ffmpeg-core.wasm', {
			contentEncoding: null,
			contentLength: String(fixture.release.files[1]?.byteLength),
			contentType: 'application/wasm',
		}],
	]));
});

test('JavaScript runtime responses accept an absent or UTF-8 charset and stage the manifest type', async () => {
	for (const contentType of [
		'text/javascript',
		'text/javascript; charset=utf-8',
		'Text/JavaScript; charset="UTF-8"',
	]) {
		const fixture = runtimeFixture({
			runtimeContentType: (name) => name.endsWith('.js') ? contentType : 'application/wasm',
		});
		const store = new MemoryRuntimeStore();

		const result = await installLatestFfmpegRuntime({
			pointerUrl: `${RUNTIME_ROOT}latest.json`,
			fetchImpl: fixture.fetch,
			store,
		});

		assert.equal(result.status, 'installed');
		assert.equal(
			store.cachedResponseHeaders.get('ffmpeg-core.js')?.contentType,
			'text/javascript; charset=utf-8',
		);
	}
});

test('JavaScript runtime responses reject non-UTF-8 charsets and extra MIME parameters', async () => {
	for (const contentType of [
		'text/javascript; charset=iso-8859-1',
		'text/javascript; charset=utf-8; version=1',
		'text/javascript; version=1',
	]) {
		const fixture = runtimeFixture({
			runtimeContentType: (name) => name.endsWith('.js') ? contentType : 'application/wasm',
		});
		const store = new MemoryRuntimeStore(previousRelease());

		await assert.rejects(
			() => installLatestFfmpegRuntime({
				pointerUrl: `${RUNTIME_ROOT}latest.json`,
				fetchImpl: fixture.fetch,
				store,
			}),
			/ffmpeg-core\.js Content-Type does not match/u,
		);
		assert.equal(store.active?.releaseId, '0'.repeat(64));
	}
});

test('WebAssembly runtime responses retain their exact parameter-free MIME requirement', async () => {
	const fixture = runtimeFixture();
	let cancelled = false;
	const fetchImpl: typeof fetch = async (input, init) => {
		void init;
		const response = await fixture.fetch(input);
		const url = String(input instanceof Request ? input.url : input);
		if (!url.endsWith('/ffmpeg-core.wasm')) return response;
		const bytes = new Uint8Array(await response.arrayBuffer());
		return new Response(new ReadableStream<Uint8Array>({
			start(controller) { controller.enqueue(bytes); },
			cancel() { cancelled = true; },
		}), {
			status: 200,
			headers: {
				'content-length': String(bytes.byteLength),
				'content-type': 'application/wasm; charset=utf-8',
			},
		});
	};
	const store = new MemoryRuntimeStore(previousRelease());

	await assert.rejects(
		() => installLatestFfmpegRuntime({
			pointerUrl: `${RUNTIME_ROOT}latest.json`,
			fetchImpl,
			store,
		}),
		/ffmpeg-core\.wasm Content-Type does not match/u,
	);
	assert.equal(cancelled, true);
	assert.equal(store.active?.releaseId, '0'.repeat(64));
});

test('encoded wire lengths do not weaken decoded manifest and runtime verification', async () => {
	for (const [fixtureOptions, expectedError] of [
		[{ alterManifest: true }, /manifest SHA-256 does not match/u],
		[{ alterFile: 'ffmpeg-core.js' }, /ffmpeg-core\.js SHA-256 does not match/u],
		[{ truncateFile: 'ffmpeg-core.wasm' }, /ffmpeg-core\.wasm.*byte length/u],
	] as const) {
		const fixture = runtimeFixture(fixtureOptions);
		const previous = previousRelease();
		const store = new MemoryRuntimeStore(previous);
		const fetchImpl = encodedFetch(
			fixture.fetch,
			(_url, decodedBytes) => decodedBytes + 29,
		);

		await assert.rejects(
			() => installLatestFfmpegRuntime({
				pointerUrl: `${RUNTIME_ROOT}latest.json`,
				fetchImpl,
				store,
			}),
			expectedError,
		);
		assert.equal(store.active, previous);
	}
});

test('unencoded manifest and runtime Content-Length mismatches remain rejected', async () => {
	for (const target of ['manifest.json', 'ffmpeg-core.js']) {
		const fixture = runtimeFixture();
		const store = new MemoryRuntimeStore(previousRelease());
		const fetchImpl = contentLengthReplacingFetch(fixture.fetch, target, (decodedBytes) => decodedBytes + 1);

		await assert.rejects(
			() => installLatestFfmpegRuntime({
				pointerUrl: `${RUNTIME_ROOT}latest.json`,
				fetchImpl,
				store,
			}),
			/Content-Length does not match its verified byte length/u,
		);
		assert.equal(store.active?.releaseId, '0'.repeat(64));
	}
});

test('an altered release manifest is rejected before a staging transaction starts', async () => {
	const fixture = runtimeFixture({ alterManifest: true });
	const previous = previousRelease();
	const store = new MemoryRuntimeStore(previous);

	await assert.rejects(
		() => installLatestFfmpegRuntime({
			pointerUrl: `${RUNTIME_ROOT}latest.json`,
			fetchImpl: fixture.fetch,
			store,
		}),
		/manifest SHA-256 does not match/u,
	);

	assert.deepEqual(store.events, []);
	assert.equal(store.active, previous);
});

test('a partial runtime update rolls back its candidate and retains the previous verified release', async () => {
	const fixture = runtimeFixture({ truncateFile: 'ffmpeg-core.wasm' });
	const previous = previousRelease();
	const store = new MemoryRuntimeStore(previous);

	await assert.rejects(
		() => installLatestFfmpegRuntime({
			pointerUrl: `${RUNTIME_ROOT}latest.json`,
			fetchImpl: fixture.fetch,
			store,
		}),
		/ffmpeg-core\.wasm.*byte length/u,
	);

	assert.deepEqual(store.events, [
		`begin:${fixture.release.releaseId}`,
		'put:ffmpeg-core.js',
		`rollback:${fixture.release.releaseId}`,
	]);
	assert.equal(store.active, previous);
	assert.deepEqual([...store.activeFiles], []);
});

test('a runtime body digest mismatch never promotes the candidate', async () => {
	const fixture = runtimeFixture({ alterFile: 'ffmpeg-core.js' });
	const store = new MemoryRuntimeStore(previousRelease());

	await assert.rejects(
		() => installLatestFfmpegRuntime({
			pointerUrl: `${RUNTIME_ROOT}latest.json`,
			fetchImpl: fixture.fetch,
			store,
		}),
		/ffmpeg-core\.js SHA-256 does not match/u,
	);
	assert.equal(store.active?.releaseId, '0'.repeat(64));
	assert.equal(store.events.at(-1), `rollback:${fixture.release.releaseId}`);
});

test('an already active identical release performs no runtime body downloads', async () => {
	const fixture = runtimeFixture();
	const store = new MemoryRuntimeStore(fixture.release);

	const result = await installLatestFfmpegRuntime({
		pointerUrl: `${RUNTIME_ROOT}latest.json`,
		fetchImpl: fixture.fetch,
		store,
	});

	assert.equal(result.status, 'current');
	assert.deepEqual(store.events, []);
	assert.deepEqual(fixture.requestedUrls, [
		`${RUNTIME_ROOT}latest.json`,
		`${RUNTIME_ROOT}releases/${fixture.release.releaseId}/manifest.json`,
	]);
});

test('runtime pointers cannot escape their versioned origin or release directory', async () => {
	for (const overrideJsPath of [
		() => 'https://example.invalid/ffmpeg-core.js',
		(releaseId: string) => `runtime/ffmpeg/0.12.10/releases/${releaseId}/../ffmpeg-core.js`,
		(releaseId: string) => `runtime/ffmpeg/0.12.10/releases/${releaseId}/nested/ffmpeg-core.js`,
	]) {
		const fixture = runtimeFixture({ overrideJsPath });
		const store = new MemoryRuntimeStore(previousRelease());
		await assert.rejects(
			() => installLatestFfmpegRuntime({
				pointerUrl: `${RUNTIME_ROOT}latest.json`,
				fetchImpl: fixture.fetch,
				store,
			}),
			/path|release directory|origin/u,
		);
		assert.deepEqual(store.events, []);
	}
});

test('cancellation preserves its exact reason and rolls back staged bytes', async () => {
	const reason = new Error('leave the installed runtime alone');
	const controller = new AbortController();
	const fixture = runtimeFixture({
		afterRuntimeRequest: (name) => {
			if (name === 'ffmpeg-core.js') controller.abort(reason);
		},
	});
	const store = new MemoryRuntimeStore(previousRelease());

	await assert.rejects(
		() => installLatestFfmpegRuntime({
			pointerUrl: `${RUNTIME_ROOT}latest.json`,
			fetchImpl: fixture.fetch,
			store,
			signal: controller.signal,
		}),
		(error: unknown) => error === reason,
	);
	assert.equal(store.active?.releaseId, '0'.repeat(64));
	assert.equal(store.events.at(-1), `rollback:${fixture.release.releaseId}`);
});

test('an early candidate-store refusal cannot strand the streaming producer', async () => {
	const fixture = runtimeFixture();
	const refusal = new Error('candidate cache quota exhausted');
	const events: string[] = [];
	const store: VerifiedRuntimeStore = {
		readActive: async () => previousRelease(),
		begin: async () => ({
			put: async () => {
				events.push('put');
				throw refusal;
			},
			commit: async () => { events.push('commit'); },
			rollback: async () => { events.push('rollback'); },
		}),
	};

	await assert.rejects(
		() => installLatestFfmpegRuntime({
			pointerUrl: `${RUNTIME_ROOT}latest.json`,
			fetchImpl: fixture.fetch,
			store,
		}),
		(error: unknown) => error === refusal,
	);
	assert.deepEqual(events, ['put', 'rollback']);
});

test('the runtime pointer is pinned to the production asset origin', async () => {
	const fixture = runtimeFixture();
	await assert.rejects(
		() => installLatestFfmpegRuntime({
			pointerUrl: 'https://example.invalid/runtime/ffmpeg/0.12.10/latest.json',
			fetchImpl: fixture.fetch,
			store: new MemoryRuntimeStore(),
		}),
		/production asset origin/u,
	);
	assert.deepEqual(fixture.requestedUrls, []);
});

function encodedFetch(
	fetchImpl: typeof fetch,
	wireLength: (url: string, decodedBytes: number) => number,
): typeof fetch {
	return async (input, init) => {
		const response = await fetchImpl(input, init);
		const url = String(input instanceof Request ? input.url : input);
		const bytes = new Uint8Array(await response.arrayBuffer());
		const headers = new Headers(response.headers);
		headers.set('content-encoding', 'br');
		headers.set('content-length', String(wireLength(url, bytes.byteLength)));
		return new Response(bytes, { status: response.status, headers });
	};
}

function contentLengthReplacingFetch(
	fetchImpl: typeof fetch,
	target: string,
	replacement: (decodedBytes: number) => number,
): typeof fetch {
	return async (input, init) => {
		const response = await fetchImpl(input, init);
		const url = String(input instanceof Request ? input.url : input);
		if (!url.endsWith(`/${target}`)) return response;
		const bytes = new Uint8Array(await response.arrayBuffer());
		const headers = new Headers(response.headers);
		headers.set('content-length', String(replacement(bytes.byteLength)));
		return new Response(bytes, { status: response.status, headers });
	};
}

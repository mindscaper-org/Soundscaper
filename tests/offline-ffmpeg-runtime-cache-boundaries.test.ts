/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
	installLatestFfmpegRuntime,
	type VerifiedRuntimeStore,
} from '../src/common/offline/ffmpeg-runtime-cache.ts';
import {
	jsonResponse,
	MemoryRuntimeStore,
	previousRelease,
	RUNTIME_ROOT,
	runtimeFixture,
} from './helpers/offline-ffmpeg-runtime-cache-fixture.ts';

const POINTER_URL = `${RUNTIME_ROOT}latest.json`;

test('release pointers reject malformed metadata before looking up the manifest', async () => {
	const fixture = runtimeFixture();
	const { pointer } = fixture;
	for (const [response, expected] of [
		[new Response(Uint8Array.of(0xff)), /not valid UTF-8 JSON/u],
		[jsonResponse([]), /pointer must be a plain object/u],
		[jsonResponse({ ...pointer, extra: true }), /unknown or missing fields/u],
		[jsonResponse({ ...pointer, releaseId: 'other' }), /lowercase SHA-256 digest/u],
		[jsonResponse({ ...pointer, releaseId: '0'.repeat(64) }), /releaseId must equal the manifest SHA-256/u],
		[jsonResponse({ ...pointer, manifest: { ...pointer.manifest, byteLength: 0 } }), /positive safe integer/u],
		[jsonResponse({ ...pointer, manifest: { ...pointer.manifest, path: '/manifest.json' } }), /path is invalid/u],
		[jsonResponse({ ...pointer, manifest: { ...pointer.manifest, path: 'other/manifest.json' } }), /exact release directory/u],
	] as const) {
		const store = new MemoryRuntimeStore(previousRelease());
		const requests: string[] = [];
		await assert.rejects(installLatestFfmpegRuntime({
			pointerUrl: POINTER_URL,
			fetchImpl: async (url) => {
				requests.push(String(url));
				return response;
			},
			store,
		}), expected);
		assert.deepEqual(requests, [POINTER_URL]);
		assert.deepEqual(store.events, []);
	}
});

test('a matching manifest digest does not bypass release identity and inventory checks', async () => {
	const cases = [
		[runtimeFixture({ transformManifest: (value) => ({ ...value, package: { ...value.package, name: '@ffmpeg/other' } }) }),
			/package identity is invalid/u],
		[runtimeFixture({ transformManifest: (value) => ({ ...value, id: 'ffmpeg-core-0.12.11' }) }),
			/ID disagrees with its package version/u],
		[runtimeFixture({ transformManifest: (value) => ({
			...value, id: 'ffmpeg-core-0.12.11', package: { ...value.package, version: '0.12.11' },
		}) }), /pointer version disagrees with its package version/u],
		[runtimeFixture({ transformManifest: (value) => ({ ...value, runtime: { ...value.runtime, publicPrefix: 'runtime/other' } }) }),
			/public prefix or file inventory is invalid/u],
		[runtimeFixture({ transformManifest: (value) => ({ ...value, publication: { manifestName: 'other.json' } }) }),
			/manifest name is invalid/u],
		[runtimeFixture({ transformManifest: (value) => ({ ...value, runtime: { ...value.runtime, files: [] } }) }),
			/exactly two runtime files/u],
		[runtimeFixture({ transformManifest: (value) => ({
			...value,
			runtime: { ...value.runtime, files: value.runtime.files.map((file) => ({ ...file, byteLength: file.byteLength + 1 })) },
		}) }), /descriptor disagrees with the release pointer/u],
		[runtimeFixture({ runtimeFileByteLength: 33 * 1024 * 1024 }), /aggregate byte limit/u],
	] as const;

	for (const [fixture, expected] of cases) {
		const active = previousRelease();
		const store = new MemoryRuntimeStore(active);
		await assert.rejects(installLatestFfmpegRuntime({
			pointerUrl: POINTER_URL,
			fetchImpl: fixture.fetch,
			store,
		}), expected);
		assert.deepEqual(fixture.requestedUrls, [POINTER_URL, `${fixture.release.baseUrl}manifest.json`]);
		assert.equal(store.active, active);
		assert.deepEqual(store.events, []);
	}
});

test('the release pointer URL rejects query strings before fetching', async () => {
	const fixture = runtimeFixture();
	await assert.rejects(installLatestFfmpegRuntime({
		pointerUrl: `${POINTER_URL}?source=other`,
		fetchImpl: fixture.fetch,
		store: new MemoryRuntimeStore(),
	}), /clean HTTPS latest.json URL/u);
	assert.deepEqual(fixture.requestedUrls, []);
});

test('runtime byte-stream rejection rolls back the candidate and preserves the installed release', async () => {
	const fixture = runtimeFixture();
	const file = fixture.release.files[0]!;
	for (const [chunk, expected] of [
		[new Uint8Array(), /invalid or oversized response chunk/u],
		[new Uint8Array(file.byteLength + 1), /byte length exceeds its verified descriptor/u],
	] as const) {
		const active = previousRelease();
		const store = new MemoryRuntimeStore(active);
		await assert.rejects(installLatestFfmpegRuntime({
			pointerUrl: POINTER_URL,
			fetchImpl: async (url, init) => {
				if (String(url) !== file.url) return fixture.fetch(url);
				assert.equal(init?.cache, 'no-store');
				return new Response(new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(chunk);
						controller.close();
					},
				}), { headers: { 'content-type': file.contentType } });
			},
			store,
		}), expected);
		assert.equal(store.active, active);
		assert.deepEqual(store.events, [
			`begin:${fixture.release.releaseId}`,
			`put:${file.name}`,
			`rollback:${fixture.release.releaseId}`,
		]);
	}
});

test('a candidate store cannot commit if it stops reading before the runtime body completes', async () => {
	const fixture = runtimeFixture();
	const file = fixture.release.files[0]!;
	const events: string[] = [];
	const store: VerifiedRuntimeStore = {
		readActive: async () => previousRelease(),
		begin: async () => ({
			put: async () => { events.push('put'); },
			commit: async () => { events.push('commit'); },
			rollback: async () => { events.push('rollback'); },
		}),
	};
	await assert.rejects(installLatestFfmpegRuntime({
		pointerUrl: POINTER_URL,
		fetchImpl: async (url) => String(url) === file.url
			? new Response(new ReadableStream<Uint8Array>({
				cancel() { events.push('cancel'); },
			}), { headers: { 'content-type': file.contentType } })
			: fixture.fetch(url),
		store,
	}), /candidate store stopped before the body completed/u);
	assert.deepEqual(events, ['put', 'cancel', 'rollback']);
});

test('installation reports both original download and candidate rollback failures', async () => {
	const fixture = runtimeFixture();
	const downloadError = new Error('connection lost during download');
	const rollbackError = new Error('candidate cache could not be removed');
	const events: string[] = [];
	const store: VerifiedRuntimeStore = {
		readActive: async () => previousRelease(),
		begin: async () => ({
			put: async () => { events.push('put'); },
			commit: async () => { events.push('commit'); },
			rollback: async () => {
				events.push('rollback');
				throw rollbackError;
			},
		}),
	};
	await assert.rejects(installLatestFfmpegRuntime({
		pointerUrl: POINTER_URL,
		fetchImpl: async (url) => {
			if (String(url).endsWith('/ffmpeg-core.js')) throw downloadError;
			return fixture.fetch(url);
		},
		store,
	}), (error: unknown) => {
		assert.ok(error instanceof AggregateError);
		assert.deepEqual(error.errors, [downloadError, rollbackError]);
		return true;
	});
	assert.deepEqual(events, ['rollback']);
});

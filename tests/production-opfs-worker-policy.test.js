/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import test from 'node:test';

import { OPFS_SYNC_OPERATION_IDS } from '../src/common/editor/storage/opfs-sync-worker-protocol.ts';

const closureUrl = new URL('../config/milestone-2-closure.json', import.meta.url);
const capabilitiesUrl = new URL('../config/production-capabilities.json', import.meta.url);

const OPERATION_IDS = [
	'canonical-pcm-chunk-read',
	'canonical-pcm-chunk-write',
	'media-asset-chunk-read',
	'media-asset-chunk-write',
	'derivative-payload-read',
	'derivative-payload-write',
];

const WEB_EVIDENCE = [
	'src/common/editor/storage/opfs-repository.ts',
	'src/common/editor/storage/opfs-sync-repository-bridge.ts',
	'src/common/editor/storage/opfs-sync-worker-client.ts',
	'src/common/editor/storage/opfs-sync-worker-protocol.ts',
	'src/common/editor/storage/opfs-sync-worker-runtime.ts',
	'src/common/editor/storage/opfs-sync-worker.ts',
	'src/common/editor/storage/opfs-sync-writer-adapters.ts',
	'tests/audio-editor-opfs-worker-client.test.ts',
	'tests/audio-editor-opfs-worker-repository.test.ts',
	'tests/audio-editor-opfs-worker-runtime.test.ts',
	'tests/audio-editor-storage-persistence.test.ts',
	'tests/browser/audio-editor-opfs-worker.spec.js',
];

test('milestone 2 closes the exact dedicated OPFS worker boundary', async () => {
	const closure = JSON.parse(await readFile(closureUrl, 'utf8'));
	const item = closure.items.find(({ id }) => id === 'm2-opfs-worker-boundary');
	assert.ok(item);
	assert.equal(item.status, 'implemented');
	assert.deepEqual(item.operationIds, OPERATION_IDS);
	assert.deepEqual([...OPFS_SYNC_OPERATION_IDS], OPERATION_IDS);
});

test('Soundscaper and Framescaper pin their dedicated OPFS worker and IndexedDB fallback evidence', async () => {
	const capabilities = JSON.parse(await readFile(capabilitiesUrl, 'utf8'));
	// This worker evidence belongs to the frozen milestone-2 product scope.
	for (const productId of ['soundscaper', 'framescaper']) {
		const tier = capabilities.products[productId].platforms['web-enhanced'];
		assert.equal(tier.status, 'partial');
		for (const path of WEB_EVIDENCE) {
			assert.ok(tier.evidence.includes(path), `${productId} is missing ${path}`);
			await assert.doesNotReject(access(new URL(`../${path}`, import.meta.url)), path);
		}
	}
});


test('Lightscaper records its own optional storage and fallback evidence', async () => {
	const capabilities = JSON.parse(await readFile(capabilitiesUrl, 'utf8'));
	const tier = capabilities.products.lightscaper.platforms['web-enhanced'];
	assert.equal(tier.status, 'partial');
	for (const path of [
		'src/lightscaper/storage/photo-media-store.ts',
		'tests/lightscaper-photo-media-store.test.ts',
		'tests/browser/lightscaper-managed-fallback-ui-current.spec.ts',
	]) {
		assert.ok(tier.evidence.includes(path), `Lightscaper is missing ${path}`);
		await assert.doesNotReject(access(new URL(`../${path}`, import.meta.url)), path);
	}
});

test('Motionscaper pins its own IndexedDB store and write leases without claiming the shared OPFS worker', async () => {
	const capabilities = JSON.parse(await readFile(capabilitiesUrl, 'utf8'));
	const tier = capabilities.products.motionscaper.platforms['web-enhanced'];
	assert.equal(tier.status, 'partial');
	for (const path of [
		'src/motionscaper/editor-project-store.ts',
		'src/motionscaper/editor-project-write-lease.ts',
		'tests/browser/motionscaper-project-lock.spec.ts',
	]) {
		assert.ok(tier.evidence.includes(path), `Motionscaper is missing ${path}`);
		await assert.doesNotReject(access(new URL(`../${path}`, import.meta.url)), path);
	}
	assert.deepEqual(tier.evidence.filter(path => WEB_EVIDENCE.includes(path)), []);
});

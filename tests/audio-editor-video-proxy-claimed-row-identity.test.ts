/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import test from 'node:test';

import { MEDIA_ASSET_CHUNK_STORAGE_TYPE } from '../src/common/editor/storage/media-asset-chunk-schema.ts';
import {
	assertVideoProxyClaimedRowCurrent,
	normalizeVideoProxyClaimedRow,
	type VideoProxyClaimStagingInput,
} from '../src/common/editor/storage/video-proxy-claim-staging-record.ts';
import { MEDIA_CONTENT_DIGEST_CHUNK_BYTES } from '../src/common/media/content-digest.ts';

const SHA256 = 'a'.repeat(64);
const INPUT: VideoProxyClaimStagingInput = {
	operationId: 'proxy-operation', projectId: 'project', sourceId: 'source',
	baseFingerprint: 'b'.repeat(64), bodyKind: 'proxy', bodyKey: `video-proxy-sha256:${SHA256}`,
	byteLength: 8, mimeType: 'video/webm',
};
const BODY_ROW = {
	sourceId: INPUT.bodyKey, kind: 'video-proxy', encoding: 'video-proxy-v1',
	mediaContentDigestVersion: 1, mediaContentToken: 'media-content-proxy-0000000000000001',
	sha256: SHA256, size: INPUT.byteLength, mimeType: INPUT.mimeType,
};
const OPFS_ROW = { ...BODY_ROW, storage: 'opfs', path: 'managed/body' };

test('the retired claimed body row comparator is absent', async () => {
	const source = new URL('../src/common/editor/storage/video-proxy-claim-row-identity.ts', import.meta.url);
	await assert.rejects(access(source), { code: 'ENOENT' });
});

test('the current claim assertion binds every verified OPFS row field', () => {
	const identity = normalizeVideoProxyClaimedRow(OPFS_ROW, INPUT);
	assert.doesNotThrow(() => assertVideoProxyClaimedRowCurrent(OPFS_ROW, INPUT, identity));
	for (const [field, value] of Object.entries({
		sourceId: 'other-body', kind: 'video-timing', encoding: 'video-proxy-v2', storage: 'memory',
		path: 'managed/replacement', mediaChunkToken: 'chunks', mediaChunkBytes: MEDIA_CONTENT_DIGEST_CHUNK_BYTES,
		mediaChunkCount: 1, mediaContentDigestVersion: 0, mediaContentToken: 'media-content-proxy-0000000000000002',
		sha256: 'c'.repeat(64), size: 9, mimeType: 'video/mp4',
	})) {
		assert.throws(() => assertVideoProxyClaimedRowCurrent({ ...OPFS_ROW, [field]: value }, INPUT, identity),
			/row generation changed/u, field);
	}
	assert.throws(() => assertVideoProxyClaimedRowCurrent({ ...OPFS_ROW, path: undefined }, INPUT, identity),
		/row generation changed/u);
});

test('a claimed IndexedDB row has a null path and an exact chunk identity', () => {
	const row = { ...BODY_ROW, storage: MEDIA_ASSET_CHUNK_STORAGE_TYPE, mediaChunkToken: 'chunks-original',
		mediaChunkBytes: MEDIA_CONTENT_DIGEST_CHUNK_BYTES, mediaChunkCount: 1 };
	const identity = normalizeVideoProxyClaimedRow(row, INPUT);
	assert.equal(identity.path, null);
	assert.doesNotThrow(() => assertVideoProxyClaimedRowCurrent(row, INPUT, identity));
	for (const [field, value] of Object.entries({
		path: 'managed/body', mediaChunkToken: 'chunks-replacement',
		mediaChunkBytes: MEDIA_CONTENT_DIGEST_CHUNK_BYTES + 1, mediaChunkCount: 2,
	})) {
		assert.throws(() => assertVideoProxyClaimedRowCurrent({ ...row, [field]: value }, INPUT, identity),
			/row generation changed/u, field);
	}
});

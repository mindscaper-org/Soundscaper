/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { MEDIA_CONTENT_DIGEST_CHUNK_BYTES } from '../src/common/media/content-digest.ts';
import { createSoundscaperNativePluginStateScapeExtension } from '../src/soundscaper/editor-native-plugin-state-scape.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

function descriptor(bytes: Uint8Array) {
	const sha256 = createHash('sha256').update(bytes).digest('hex');
	return { kind: 'native-plugin-state' as const, bodyId: `native-plugin-state:${sha256}`, sha256, byteLength: bytes.byteLength };
}

function state(instanceId: string, stateBody: ReturnType<typeof descriptor>) {
	return { instanceId, stateBody, format: 'clap' as const, stablePluginId: 'test.plugin', binarySha256: 'ab'.repeat(32),
		enabled: true, bypassed: false, continuity: 'live' as const, latencySamples: 0 };
}

test('Scape rejects inconsistent lengths for a shared native state body before metadata lookup', async () => {
	const body = descriptor(Uint8Array.of(1, 2));
	const project = createSoundscaperProject({ nativePluginStates: [state('first', { ...body, byteLength: 1 }), state('second', body)] });
	const store = { getMediaAssetMetadata: () => null, getNativePluginStateBodyMetadata: () => body };
	const extension = createSoundscaperNativePluginStateScapeExtension();
	await assert.rejects(async () => extension.planExportAssets({ project, store }), /disagree on byte length/u);
});

test('Scape cancels native state export planning when the final metadata read returns', async () => {
	const body = descriptor(Uint8Array.of(1));
	const project = createSoundscaperProject({ nativePluginStates: [state('one', body)] });
	const abort = new AbortController();
	const reason = new DOMException('Canceled during metadata lookup', 'AbortError');
	const store = { getMediaAssetMetadata: () => null, async getNativePluginStateBodyMetadata() { abort.abort(reason); return body; } };
	const extension = createSoundscaperNativePluginStateScapeExtension();
	await assert.rejects(async () => extension.planExportAssets({ project, store, signal: abort.signal }),
		(error: unknown) => error === reason);
});

test('Scape verifies native state from bounded Blob slices and checks the actual bytes', async () => {
	const bytes = new Uint8Array(MEDIA_CONTENT_DIGEST_CHUNK_BYTES + 32);
	bytes[0] = 4;
	bytes[bytes.length - 1] = 3;
	const body = descriptor(bytes);
	const project = createSoundscaperProject({ nativePluginStates: [state('multi-chunk', body)] });
	const store = { getMediaAssetMetadata: () => null, getNativePluginStateBodyMetadata: () => body };
	const extension = createSoundscaperNativePluginStateScapeExtension();
	const [asset] = await extension.planExportAssets({ project, store });
	assert.ok(asset);
	const blob = new Blob([bytes]);
	blob.arrayBuffer = () => Promise.reject(new Error('The entire body must not be copied at once.'));
	await extension.validateExportAssetBody(asset, blob);
	bytes[bytes.length - 1] = 7;
	const tampered = new Blob([bytes]);
	tampered.arrayBuffer = () => Blob.prototype.arrayBuffer.call(blob);
	await assert.rejects(async () => extension.validateExportAssetBody(asset, tampered), /failed its SHA-256/u);
});

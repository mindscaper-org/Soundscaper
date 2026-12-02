#!/usr/bin/env node
/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { loadBundledAmrAudioCodecRuntime } from '../desktop/bundled-amr-audio-codec-runtime.ts';
import { DESKTOP_CODEC_TARGETS } from '../src/common/editor/desktop-codec-provider-catalog.ts';

const root = new URL('../src/common/editor/amr/', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('source-manifest.json', root), 'utf8'));
for (const row of [...manifest.localFiles, ...manifest.licenseFiles, manifest.wasm]) {
	const bytes = await readFile(new URL(row.path, root));
	if (row.byteLength !== undefined) assert.equal(bytes.byteLength, row.byteLength, row.path);
	assert.equal(createHash('sha256').update(bytes).digest('hex'), row.sha256, row.path);
}
for (const target of DESKTOP_CODEC_TARGETS) assert.ok(await loadBundledAmrAudioCodecRuntime({ target }), target);
process.stdout.write('AMR payload identity, source pins, and five target-profile canaries verified.\n');

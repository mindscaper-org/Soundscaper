/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { legacySoundscaperArchive } from '../native/soundscaper-tracktion/tests/legacy_project_fixture.ts';
import { stageLegacyTracktionArchive } from '../src/soundscaper/tracktion-legacy-archive.ts';
import { rewriteScapeManifest } from './helpers/scape-archive-rewrite.js';

test('the Tracktion archive converter checks the PCM digest before writing an Edit', async () => {
	const original = await legacySoundscaperArchive();
	const corrupt = await rewriteScapeManifest(original, (manifest: { assets: { sha256: string }[] }) => {
		manifest.assets[0]!.sha256 = '0'.repeat(64);
	});
	const files: string[] = [];
	await assert.rejects(stageLegacyTracktionArchive(corrupt, {
		async writeFile(path, write) {
			files.push(path);
			await write(async () => {});
		},
	}), /SHA-256 verification/u);
	assert.deepEqual(files, ['media/00000000000000000000000000000001.wav']);
});

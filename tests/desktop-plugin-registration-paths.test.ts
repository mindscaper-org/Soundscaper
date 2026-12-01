/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { scanRootLocation } from '../desktop/plugin-registration-paths.ts';

test('Windows plug-in scan grants use canonical casing and preserve their quarantine key',
	{ skip: process.platform !== 'win32' }, async (context) => {
		const parent = await realpath(await mkdtemp(join(tmpdir(), 'soundscaper-plugin-root-')));
		context.after(() => rm(parent, { recursive: true, force: true }));
		const configured = join(parent, 'VstPlugins');
		const canonical = join(parent, 'VSTPlugins');
		await mkdir(canonical);
		const scan = scanRootLocation({ path: configured, format: 'vst2' });
		assert.ok(scan);
		assert.equal(scan.path, canonical);
		assert.equal(scan.scanDigest, createHash('sha256').update(`vst2\u0000${configured}`).digest('hex'));
	});

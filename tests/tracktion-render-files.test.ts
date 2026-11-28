/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createTracktionRenderFiles } from '../desktop/tracktion-render-files.ts';

test('a desktop render file is read in bounded ranges and removed with its document', async () => {
	const root = await mkdtemp(join(tmpdir(), 'tracktion-render-lease-'));
	const files = createTracktionRenderFiles();
	const path = join(root, 'mix.wav');
	const owner = {};
	try {
		await writeFile(path, Uint8Array.of(1, 2, 3, 4));
		const descriptor = await files.publish(owner, path, 4, () => rm(path));
		assert.deepEqual(Object.keys(descriptor).sort(), ['id', 'size']);
		const request = { id: descriptor.id, offset: 1, length: 2 };
		await assert.rejects(files.read({}, request), /unavailable/u);
		await assert.rejects(files.read(owner, { ...request, length: 4 }), /bounded/u);
		assert.deepEqual(new Uint8Array(await files.read(owner, request)), Uint8Array.of(2, 3));
		await files.revokeOwner(owner);
		assert.deepEqual(await readdir(root), []);
		await assert.rejects(files.read(owner, request), /unavailable/u);
	} finally {
		await files.dispose();
		await rm(root, { recursive: true, force: true });
	}
});

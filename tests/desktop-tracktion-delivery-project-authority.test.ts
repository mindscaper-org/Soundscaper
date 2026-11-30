/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { openTracktionProjectLibrary } from '../desktop/tracktion-project-library.ts';

test('Tracktion project-library shutdown drains admitted delivery reads before retiring their authority', async context => {
	const root = await mkdtemp(join(tmpdir(), 'tracktion-delivery-library-'));
	context.after(async () => { await rm(root, { recursive: true, force: true }); });
	const library = await openTracktionProjectLibrary({ configRoot: root, appDataPath: root,
		onLeaseLost: error => assert.fail(String(error)), confirmFileSizeWarning: async () => false });
	const admitted = library.readDeliveryAuthority('missing-project');
	const [read, closed] = await Promise.allSettled([admitted, library.close()]);
	assert.deepEqual(closed, { status: 'fulfilled', value: undefined });
	assert.deepEqual(read, { status: 'fulfilled', value: null });
	assert.equal(await library.readDeliveryAuthority('missing-project'), null);
});

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { assertSidechainRender, sidechainProjectEntries } from './sidechain_fixture.ts';
import { waveData } from './wave_fixture.ts';

test('Tracktion renders a sidechain detector with no direct output', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable, 'Build the Tracktion peer first.');
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-sidechain-'));
	const projectDirectory = join(root, 'Edit');
	const exchangeDirectory = join(root, 'exchange');
	const output = join(exchangeDirectory, 'output');
	try {
		await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
		await Promise.all(Object.entries(sidechainProjectEntries()).map(([path, data]) => writeFile(join(projectDirectory, path), data)));
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), mode: 'open' });
		try {
			const asset = 'a1'.repeat(16);
			await peer.request({ kind: 'render', revision: 0, asset });
			assertSidechainRender(waveData(await readFile(join(output, `${asset}.wav`))));
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

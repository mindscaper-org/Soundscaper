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
	assertSidechainRender(await render(sidechainProjectEntries()));
});

test('Tracktion Gate opens and closes on an external detector', async () => {
	const entries = sidechainProjectEntries();
	const edit = Buffer.from(entries['project.tracktionedit']!).toString().replace(
		/type="compressor"[^>]+/u,
		'type="soundscaperGate" enabled="1" sidechainSourceID="20" threshold="-20" rangeDb="-12.041199826559248" attack="0" release="0.01" hold="0"',
	);
	entries['project.tracktionedit'] = Buffer.from(edit);
	const pcm = await render(entries);
	for (let channel = 0; channel < 2; ++channel) {
		assert.deepEqual([8_000, 24_000, 40_000].map(frame => pcm.readInt16LE(frame * 4 + channel * 2)), [512, 2048, 512]);
	}
});

async function render(entries: Record<string, Uint8Array>): Promise<Buffer> {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable, 'Build the Tracktion peer first.');
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-sidechain-'));
	const projectDirectory = join(root, 'Edit');
	const exchangeDirectory = join(root, 'exchange');
	const output = join(exchangeDirectory, 'output');
	try {
		await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
		await Promise.all(Object.entries(entries).map(([path, data]) => writeFile(join(projectDirectory, path), data)));
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), mode: 'open' });
		try {
			const asset = 'a1'.repeat(16);
			await peer.request({ kind: 'render', revision: 0, asset });
			return waveData(await readFile(join(output, `${asset}.wav`)));
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { waveData, wavFixture } from './wave_fixture.ts';

const frames = 24_000;
const placement = 4_096;
const destination = 32_768;
const linear = 'fadeIn="0.125" fadeOut="0.125"';
const curved = linear + ' fadeInType="4" fadeOutType="2"';
const cases = [
	{ name: 'both partial fades', operation: 'copyRange', mode: 'overlap', from: 3_072, until: 20_992, fades: linear },
	{ name: 'curved fades in a Cut', operation: 'cutRange', mode: 'insertTracks', from: 3_072, until: 20_992, fades: curved },
	{ name: 'a leading fade removed from the selection', operation: 'copyRange', mode: 'insertAll', from: 7_168, until: 20_992, fades: linear },
	{ name: 'a trailing fade removed from the selection', operation: 'copyRange', mode: 'overlap', from: 3_072, until: 16_896, fades: linear },
	{ name: 'the whole faded clip', operation: 'copyRange', mode: 'overlap', from: 0, until: frames, fades: linear },
	{ name: 'a previously trimmed fade', operation: 'copyRange', mode: 'overlap', from: 3_072, until: 20_992, fades: curved },
	{ name: 'no fade', operation: 'copyRange', mode: 'overlap', from: 3_072, until: 20_992, fades: '' },
] as const;

for (const { name, operation, mode, from, until, fades } of cases) void test(`Tracktion clipboard preserves audible samples for ${name}`, async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-clipboard-fade-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange');
	const input = join(exchangeDirectory, 'input');
	const output = join(exchangeDirectory, 'output');
	const edit = join(projectDirectory, 'project.tracktionedit');
	const source = 'a'.repeat(32);
	const mixAsset = 'b'.repeat(32);
	const wave = join(output, mixAsset + '.wav');
	const options = { executable, projectDirectory, exchangeDirectory, clipboardDirectory: join(root, 'clipboard'), stateDirectory: join(root, 'state') };
	const render = async (peer: ReturnType<typeof launchTracktionPeer>, revision: number) => {
		await rm(wave, { force: true });
		await peer.request({ kind: 'render', asset: mixAsset, revision, start: 0, end: destination + until - from });
		return waveData(await readFile(wave));
	};
	try {
		await Promise.all([mkdir(input, { recursive: true }), mkdir(output, { recursive: true })]);
		await writeFile(join(input, source + '.wav'), wavFixture(frames));
		const created = launchTracktionPeer({ ...options, mode: 'create', sampleRate: 48_000 });
		let trackId: string;
		let clipId: string;
		try {
			const { tracks: [track] } = await created.request({ kind: 'project', offset: 0 });
			assert.ok(track);
			trackId = track.id;
			const imported = await created.request({ kind: 'importFile', revision: 0, trackId, asset: source, start: placement, name: 'Tone' });
			assert.ok(imported.itemId);
			clipId = imported.itemId;
			await created.request({ kind: 'save', revision: imported.revision });
		} finally { await created.close(); }
		if (fades) {
			const xml = await readFile(edit, 'utf8');
			const authored = xml.replace('<AUDIOCLIP ', `<AUDIOCLIP ${fades} `);
			assert.notEqual(authored, xml);
			await writeFile(edit, authored);
		}

		const peer = launchTracktionPeer({ ...options, mode: 'open' });
		let after: Buffer;
		try {
			let revision = 0;
			if (name === 'a previously trimmed fade') {
				const trimmed = await peer.request({ kind: 'trim', revision, clipId, start: placement + 1_024, end: placement + 23_040 });
				revision = trimmed.revision;
			}
			const original = await render(peer, revision);
			assert.equal(original.readInt16LE((12_288 + placement) * 4), 4_096);
			const copied = await peer.request({ kind: operation, mode: 'leaveGap', trackId, revision, start: placement + from, end: placement + until });
			const beforePaste = await render(peer, copied.revision);
			const pasted = await peer.request({ kind: 'pasteRange', mode, trackId, revision: copied.revision, start: destination });
			after = await render(peer, pasted.revision);
			assert.equal(after.subarray(0, destination * 4).equals(beforePaste.subarray(0, destination * 4)), true, 'Paste leaves the existing timeline intact');
			assert.equal(after.subarray(destination * 4).equals(original.subarray((placement + from) * 4, (placement + until) * 4)), true,
				'Pasted samples match the selected source frames instead of re-anchoring the fades');
			const { clips } = await peer.request({ kind: 'clips', offset: 0, trackId, revision: pasted.revision });
			assert.deepEqual(clips.filter(({ start }) => start === destination).map(({ start, end, sourceOffset }) => [start, end, sourceOffset]),
				[[destination, destination + until - from, from]]);
			const undone = await peer.request({ kind: 'undo', revision: pasted.revision });
			assert.equal((await render(peer, undone.revision)).equals(beforePaste), true);
			const redone = await peer.request({ kind: 'redo', revision: undone.revision });
			assert.equal((await render(peer, redone.revision)).equals(after), true);
			await peer.request({ kind: 'save', revision: redone.revision });
		} finally { await peer.close(); }
		const reopened = launchTracktionPeer({ ...options, mode: 'open' });
		try { assert.equal((await render(reopened, 0)).equals(after), true); }
		finally { await reopened.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

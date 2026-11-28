/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { waveData, wavFixture } from './wave_fixture.ts';

const frames = 24_000;
const cases = [
	{ name: 'partial leading fade', start: 0, end: 3_001, mode: 'leaveGap', faded: true, splitAt: null },
	{ name: 'whole leading fade', start: 0, end: 7_001, mode: 'allTracks', faded: true, splitAt: null },
	{ name: 'partial trailing fade', start: 21_001, end: frames, mode: 'leaveGap', faded: true, splitAt: null },
	{ name: 'whole trailing fade', start: 17_001, end: frames, mode: 'leaveGap', faded: true, splitAt: null },
	{ name: 'interior into fade out', start: 17_001, end: 21_001, mode: 'perClip', faded: true, splitAt: null },
	{ name: 'track-ripple fade', start: 0, end: 3_001, mode: 'track', faded: true, splitAt: null },
	{ name: 'previously split fade window', start: 3_001, end: 4_501, mode: 'leaveGap', faded: true, splitAt: 3_001 },
	{ name: 'dry audio', start: 0, end: 3_001, mode: 'leaveGap', faded: false, splitAt: null },
] as const;

for (const { name, start, end, mode, faded, splitAt } of cases) void test(`Tracktion range Delete preserves kept audio for ${name}`, async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-delete-fade-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange');
	const input = join(exchangeDirectory, 'input');
	const output = join(exchangeDirectory, 'output');
	const edit = join(projectDirectory, 'project.tracktionedit');
	const source = 'a'.repeat(32);
	const destination = 'b'.repeat(32);
	const wave = join(output, destination + '.wav');
	const options = { executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state') };
	const mix = async (peer: ReturnType<typeof launchTracktionPeer>, revision: number) => {
		await rm(wave, { force: true });
		await peer.request({ kind: 'render', asset: destination, revision, start: 0, end: frames });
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
			const imported = await created.request({ kind: 'importFile', revision: 0, trackId, asset: source, start: 0, name: 'Tone' });
			assert.ok(imported.itemId);
			clipId = imported.itemId;
			await created.request({ kind: 'save', revision: imported.revision });
		} finally { await created.close(); }
		if (faded) {
			const xml = await readFile(edit, 'utf8');
			const authored = xml.replace('<AUDIOCLIP ', '<AUDIOCLIP fadeIn="0.125" fadeOut="0.125" ');
			assert.notEqual(authored, xml);
			await writeFile(edit, authored);
		}

		const opened = launchTracktionPeer({ ...options, mode: 'open' });
		let after: Buffer;
		try {
			let revision: number = 0;
			if (splitAt !== null) {
				const split = await opened.request({ kind: 'split', clipId, revision, frame: splitAt });
				revision = split.revision;
			}
			const before = await mix(opened, revision);
			assert.equal(before.readInt16LE(3_000 * 4), faded ? 2_048 : 4_096);
			const scope = mode === 'allTracks' ? { mode, trackId: null } as const : { mode, trackId } as const;
			const result = await opened.request({ kind: 'deleteRange', ...scope, revision, start, end });
			after = await mix(opened, result.revision);
			const expected = Buffer.alloc(frames * 4);
			before.copy(expected, 0, 0, start * 4);
			before.copy(expected, (mode === 'leaveGap' ? end : start) * 4, end * 4);
			if (mode === 'leaveGap') {
				assert.equal(after.equals(expected), true, 'Leave Gap preserves every retained audio sample');
			} else {
				// Moving a fade shifts the rendering block alignment and can round one PCM level differently.
				for (let sample = 0; sample < expected.length; sample += 2)
					assert.ok(Math.abs(after.readInt16LE(sample) - expected.readInt16LE(sample)) <= 1,
						`Ripple preserves the mapped audio at frame ${Math.floor(sample / 4)}`);
			}
			const undone = await opened.request({ kind: 'undo', revision: result.revision });
			assert.equal((await mix(opened, undone.revision)).equals(before), true);
			const redone = await opened.request({ kind: 'redo', revision: undone.revision });
			assert.equal((await mix(opened, redone.revision)).equals(after), true);
			await opened.request({ kind: 'save', revision: redone.revision });
		} finally { await opened.close(); }
		const reopened = launchTracktionPeer({ ...options, mode: 'open' });
		try { assert.equal((await mix(reopened, 0)).equals(after), true); }
		finally { await reopened.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

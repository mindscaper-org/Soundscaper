/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { waveData, wavFixture } from './wave_fixture.ts';

const frames = 24_000;
const linearFades = 'fadeIn="0.125" fadeOut="0.125"';
const cases = [
	{ name: 'partial leading fade', start: 3_001, end: frames, fades: linearFades },
	{ name: 'whole leading fade', start: 7_001, end: frames, fades: linearFades },
	{ name: 'partial trailing fade', start: 0, end: 21_001, fades: linearFades },
	{ name: 'whole trailing fade', start: 0, end: 17_001, fades: linearFades },
	{ name: 'both curved fades', start: 3_001, end: 21_001, fades: linearFades + ' fadeInType="4" fadeOutType="2"' },
	{ name: 'dry audio', start: 3_001, end: 21_001, fades: '' },
] as const;

for (const { name, start, end, fades } of cases) void test(`Tracktion Trim preserves kept samples for ${name}`, async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-trim-fade-'));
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
		if (fades) {
			const xml = await readFile(edit, 'utf8');
			const authored = xml.replace('<AUDIOCLIP ', `<AUDIOCLIP ${fades} `);
			assert.notEqual(authored, xml);
			await writeFile(edit, authored);
		}

		const opened = launchTracktionPeer({ ...options, mode: 'open' });
		let after: Buffer;
		try {
			const before = await mix(opened, 0);
			assert.equal(before.readInt16LE(12_000 * 4), 4_096);
			if (fades) assert.ok(before.readInt16LE(3_000 * 4) < 4_096);
			const result = await opened.request({ kind: 'trim', clipId, revision: 0, start, end });
			after = await mix(opened, result.revision);
			const expected = Buffer.alloc(frames * 4);
			before.copy(expected, start * 4, start * 4, end * 4);
			assert.equal(after.equals(expected), true, 'Trim changes only the selected clip boundaries');
			const { clips } = await opened.request({ kind: 'clips', offset: 0, trackId, revision: result.revision });
			assert.deepEqual(clips.map((clip) => [clip.start, clip.end, clip.sourceOffset]), [[start, end, start]]);
			const undone = await opened.request({ kind: 'undo', revision: result.revision });
			assert.equal((await mix(opened, undone.revision)).equals(before), true);
			const redone = await opened.request({ kind: 'redo', revision: undone.revision });
			assert.equal((await mix(opened, redone.revision)).equals(after), true);
			let revision: number = redone.revision;
			if (name === 'both curved fades') {
				const nextStart = start + 101;
				const nextEnd = end - 117;
				const retrimmed = await opened.request({ kind: 'trim', clipId, revision, start: nextStart, end: nextEnd });
				after = await mix(opened, retrimmed.revision);
				const retained = Buffer.alloc(frames * 4);
				before.copy(retained, nextStart * 4, nextStart * 4, nextEnd * 4);
				assert.equal(after.equals(retained), true, 'a repeated Trim preserves the original stored fade shape');
				revision = retrimmed.revision;
			}
			await opened.request({ kind: 'save', revision });
		} finally { await opened.close(); }
		const reopened = launchTracktionPeer({ ...options, mode: 'open' });
		try { assert.equal((await mix(reopened, 0)).equals(after), true); }
		finally { await reopened.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

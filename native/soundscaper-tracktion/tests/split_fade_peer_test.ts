/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { waveData, wavFixture } from './wave_fixture.ts';

const linearFades = 'fadeIn="0.125" fadeOut="0.125"';
const cases = [
	{ name: 'fade in', frame: 3_001, fades: linearFades, repeated: 4_501 },
	{ name: 'fade out', frame: 21_001, fades: linearFades, repeated: null },
	{ name: 'curved fade', frame: 3_001, fades: linearFades + ' fadeInType="4" fadeOutType="2"', repeated: null },
	{ name: 'between fades', frame: 12_001, fades: linearFades, repeated: null },
	{ name: 'dry audio', frame: 3_001, fades: '', repeated: null },
] as const;

for (const { name, frame, fades, repeated } of cases) void test(`Tracktion Split preserves audible samples for ${name}`, async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-split-fade-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange');
	const input = join(exchangeDirectory, 'input');
	const output = join(exchangeDirectory, 'output');
	const edit = join(projectDirectory, 'project.tracktionedit');
	const sourceId = 'a'.repeat(32);
	const outputId = 'b'.repeat(32);
	const waveFile = join(output, outputId + '.wav');
	const frames = 24_000;
	const options = { executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state') };
	const mix = async (peer: ReturnType<typeof launchTracktionPeer>, revision: number) => {
		await rm(waveFile, { force: true });
		await peer.request({ kind: 'render', asset: outputId, revision });
		return waveData(await readFile(waveFile));
	};
	try {
		await Promise.all([mkdir(input, { recursive: true }), mkdir(output, { recursive: true })]);
		await writeFile(join(input, sourceId + '.wav'), wavFixture(frames));
		const created = launchTracktionPeer({ ...options, mode: 'create', sampleRate: 48_000 });
		let clipId: string;
		let trackId: string;
		try {
			const { tracks: [track] } = await created.request({ kind: 'project', offset: 0 });
			assert.ok(track);
			trackId = track.id;
			const imported = await created.request({ kind: 'importFile', revision: 0, trackId, asset: sourceId, start: 0, name: 'Tone' });
			assert.ok(imported.itemId);
			clipId = imported.itemId;
			await created.request({ kind: 'save', revision: imported.revision });
		} finally { await created.close(); }
		if (fades) {
			const initial = await readFile(edit, 'utf8');
			const authored = initial.replace('<AUDIOCLIP ', `<AUDIOCLIP ${fades} `);
			assert.notEqual(authored, initial);
			await writeFile(edit, authored);
		}

		const opened = launchTracktionPeer({ ...options, mode: 'open' });
		let initialMix: Buffer;
		try {
			initialMix = await mix(opened, 0);
			assert.equal(initialMix.length, frames * 4);
			if (fades) {
				assert.equal(initialMix.readInt16LE(0), 0);
				assert.equal(initialMix.readInt16LE(12_000 * 4), 4_096);
				assert.ok(initialMix.readInt16LE(3_000 * 4) < 4_096);
			}
			const split = await opened.request({ kind: 'split', clipId, revision: 0, frame });
			const { clips } = await opened.request({ kind: 'clips', trackId, offset: 0, revision: split.revision });
			assert.deepEqual(clips.map((clip) => [clip.start, clip.end]), [[0, frame], [frame, frames]]);
			assert.equal((await mix(opened, split.revision)).equals(initialMix), true, 'Split changes boundaries without changing gain');
			const undo = await opened.request({ kind: 'undo', revision: split.revision });
			assert.equal((await mix(opened, undo.revision)).equals(initialMix), true);
			const redo = await opened.request({ kind: 'redo', revision: undo.revision });
			assert.equal((await mix(opened, redo.revision)).equals(initialMix), true);
			let revision = redo.revision;
			if (repeated !== null) {
				assert.ok(split.itemId);
				const later = await opened.request({ kind: 'split', clipId: split.itemId, revision, frame: repeated });
				assert.equal((await mix(opened, later.revision)).equals(initialMix), true, 'Split again preserves a saved fade window');
				revision = later.revision;
			}
			await opened.request({ kind: 'save', revision });
		} finally { await opened.close(); }

		const reopened = launchTracktionPeer({ ...options, mode: 'open' });
		try {
			assert.equal((await mix(reopened, 0)).equals(initialMix), true);
			if (repeated !== null) {
				const { clips } = await reopened.request({ kind: 'clips', trackId, offset: 0, revision: 0 });
				const tail = clips.find((clip) => clip.start === repeated);
				assert.ok(tail);
				const trimStart = repeated + 127;
				const trimmed = await reopened.request({ kind: 'trim', clipId: tail.id, revision: 0, start: trimStart, end: frames });
				const trimmedMix = await mix(reopened, trimmed.revision);
				assert.equal(trimmedMix.subarray(trimStart * 4).equals(initialMix.subarray(trimStart * 4)), true,
					'trimming the fragment preserves the fade over the retained source interval');
				const restored = await reopened.request({ kind: 'undo', revision: trimmed.revision });
				assert.equal((await mix(reopened, restored.revision)).equals(initialMix), true);

				const start = frames + 1_000;
				const moved = await reopened.request({ kind: 'moveClip', trackId, clipId: tail.id, revision: restored.revision, start });
				const actual = await mix(reopened, moved.revision);
				assert.equal(actual.subarray(0, repeated * 4).equals(initialMix.subarray(0, repeated * 4)), true);
				const movedMix = actual.subarray(start * 4);
				const expected = initialMix.subarray(repeated * 4);
				assert.equal(movedMix.length, expected.length);
				// Moving the clip changes block alignment and can round one PCM level differently.
				for (let offset = 0; offset < expected.length; offset += 2)
					assert.ok(Math.abs(movedMix.readInt16LE(offset) - expected.readInt16LE(offset)) <= 1, 'moving a fragment carries its fade phase');
			}
		} finally { await reopened.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

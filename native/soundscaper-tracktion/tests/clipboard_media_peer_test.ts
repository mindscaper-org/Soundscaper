/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { TracktionRejectedCommand } from '../../../desktop/tracktion-peer-contract.ts';
import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { waveData, wavFixture } from './wave_fixture.ts';

for (const kind of ['copyRange', 'cutRange'] as const) test(`Tracktion ${kind} preserves the Edit and clipboard when the selected WAV is truncated`, async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-clipboard-wav-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange');
	const clipboardDirectory = join(root, 'clipboard');
	const savedEdit = join(projectDirectory, 'project.tracktionedit');
	const media = join(projectDirectory, 'media');
	const input = join(exchangeDirectory, 'input');
	const output = join(exchangeDirectory, 'output');
	const selection = join(clipboardDirectory, 'selection.xml');
	const code = 'a'.repeat(32);
	const current = 'b'.repeat(32);
	const frames = 4800;
	const before = wavFixture(frames);
	const after = wavFixture(frames);
	const replacement = waveData(after);
	for (let offset = 0; offset < replacement.length; offset += 2)
		replacement.writeInt16LE(-replacement.readInt16LE(offset), offset);
	const view = { kind: 'project', offset: 0 } as const;
	try {
		await Promise.all([mkdir(input, { recursive: true }), mkdir(output, { recursive: true })]);
		await Promise.all([writeFile(join(input, `${code}.wav`), before), writeFile(join(input, `${current}.wav`), after)]);
		const launch = { executable, projectDirectory, exchangeDirectory, clipboardDirectory, stateDirectory: join(root, 'settings') };
		const peer = launchTracktionPeer({ ...launch, mode: 'create', sampleRate: 48_000 });
		try {
			const { tracks: [track] } = await peer.request(view);
			assert.ok(track);
			const add = { kind: 'importFile', trackId: track.id } as const;
			await peer.request({ ...add, revision: 0, asset: code, name: 'Earlier', start: 0 });
			const [oldSource] = await readdir(media);
			assert.ok(oldSource);
			await peer.request({ ...add, revision: 1, asset: current, name: 'Later', start: frames });
			const changedSource = (await readdir(media)).find((name) => name !== oldSource);
			assert.ok(changedSource);
			const source = join(media, changedSource);
			await peer.request({ kind: 'save', revision: 2 });
			const revisionBefore = await peer.request(view);
			const originalEdit = await readFile(savedEdit);
			const range = { revision: 2, trackId: track.id, mode: 'leaveGap' } as const;
			await peer.request({ kind: 'copyRange', ...range, start: 0, end: frames });
			const originalSelection = await readFile(selection, 'utf8');
			const generation = /generation="([0-9a-f]{32})"/u.exec(originalSelection)?.[1];
			assert.ok(generation);
			const clipboardEntries = (await readdir(clipboardDirectory)).sort();
			const stagedAudio = join(clipboardDirectory, generation, 'media', oldSource);
			const command = { kind, ...range, start: frames, end: 2 * frames };
			await writeFile(source, after.subarray(0, after.length / 2));
			try {
				await assert.rejects(peer.request(command), (error) =>
					error instanceof TracktionRejectedCommand && /clipboard.*complete.*audio/u.test(error.message));
				assert.deepEqual(await peer.request(view), revisionBefore);
				assert.deepEqual(await readFile(savedEdit), originalEdit);
				assert.equal(await readFile(selection, 'utf8'), originalSelection);
				assert.deepEqual(await readFile(stagedAudio), before);
				assert.deepEqual((await readdir(clipboardDirectory)).sort(), clipboardEntries);
			} finally { await writeFile(source, after); }
			const copied = await peer.request(command);
			const pastedAt = 3 * frames;
			const pasted = await peer.request({ kind: 'pasteRange', revision: copied.revision,
				mode: 'overlap', start: pastedAt, trackId: track.id });
			const expectedCount = kind === 'cutRange' ? 2 : 3;
			assert.equal((await peer.request(view)).tracks[0]?.clipCount, expectedCount);
			const undo = await peer.request({ kind: 'undo', revision: pasted.revision });
			const redo = await peer.request({ kind: 'redo', revision: undo.revision });
			await peer.request({ kind: 'save', revision: redo.revision });
			const reopened = launchTracktionPeer({ ...launch, stateDirectory: join(root, 'verification'), mode: 'open' });
			try {
				assert.equal((await reopened.request(view)).tracks[0]?.clipCount, expectedCount);
				await reopened.request({ kind: 'render', revision: 0, asset: code });
				const pcm = waveData(await readFile(join(output, `${code}.wav`)));
				const expected = Buffer.alloc(4 * frames * 4);
				waveData(before).copy(expected);
				if (kind === 'copyRange') replacement.copy(expected, frames * 4);
				replacement.copy(expected, pastedAt * 4);
				assert.ok(pcm.equals(expected), 'reopen preserves the retried selection and exact audio');
			} finally { await reopened.close(); }
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

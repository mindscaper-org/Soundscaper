/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { localAudioFolderFromSelection, readLocalAudioFolder } from '../src/common/editor/controller/import/local-audio-browser.ts';
import { beginLocalAudioDrag, LOCAL_AUDIO_DRAG_TYPE, takeLocalAudioDrag } from '../src/common/editor/controller/import/local-audio-drag.ts';

function folderFile(path: string): File {
	const file = new File([], path.split('/').at(-1)!);
	Object.defineProperty(file, 'webkitRelativePath', { value: path });
	return file;
}

test('a directory selection groups supported audio into folders and skips mixed projects and documents', async () => {
	const tree = localAudioFolderFromSelection([
		folderFile('Samples/Takes/tone.wav'), folderFile('Samples/Readme.txt'),
		folderFile('Samples/Old/song.aup3'), folderFile('Samples/z.flac'), folderFile('Samples/a.MP3'),
	]);
	assert.ok(tree);
	const root = await readLocalAudioFolder(tree.folder, new AbortController().signal);
	assert.deepEqual(root.map(entry => [entry.kind, entry.name]), [['folder', 'Takes'], ['audio', 'a.MP3'], ['audio', 'z.flac']]);
	const child = root[0];
	assert.ok(child?.kind === 'folder');
	assert.equal(tree.find(['Samples', 'Takes']), child.folder);
	const [entry] = await readLocalAudioFolder(child.folder, new AbortController().signal);
	assert.ok(entry?.kind === 'audio');
	assert.equal((await entry.file()).name, 'tone.wav');
});

test('local audio drags are single-use and expire on cancellation', async () => {
	const data = new Map<string, string>();
	const transfer = { setData: (type: string, value: string) => { data.set(type, value); }, getData: (type: string) => data.get(type) ?? '' };
	const file = async () => new File([], 'tone.wav');
	const cancel = beginLocalAudioDrag(transfer, file);
	assert.ok(data.get(LOCAL_AUDIO_DRAG_TYPE));
	assert.equal(takeLocalAudioDrag({ getData: () => 'different' }), null);
	assert.equal((await takeLocalAudioDrag(transfer)?.())?.name, 'tone.wav');
	assert.equal(takeLocalAudioDrag(transfer), null);
	cancel();
	beginLocalAudioDrag(transfer, file)();
	assert.equal(takeLocalAudioDrag(transfer), null);
});

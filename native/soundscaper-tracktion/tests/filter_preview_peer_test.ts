/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';
import { tracktionFilterToken } from '../../../src/soundscaper/tracktion-filter-contract.ts';
import { buildLegacyTracktionEdit } from '../../../src/soundscaper/tracktion-legacy-edit.ts';
import { waveData, wavFixture } from './wave_fixture.ts';

void test('a temporary master filter override stays out of offline PCM and the saved Edit', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const source = { id: 'tone', sampleRate: 48_000, frameCount: 24_000, channelCount: 2 };
	const base = createSoundscaperProject({ sources: [source],
		tracks: [{ id: 'voice', type: 'audio', clipIds: ['clip'] }],
		clips: [{ id: 'clip', sourceId: source.id, durationFrames: source.frameCount, sourceDurationFrames: source.frameCount }] });
	const strip = { kind: 'master' } as const;
	const effect = { id: 'filter', type: 'lowpass', enabled: true, params: { frequency: 1000, q: .707 } };
	const project = createSoundscaperProject({ ...base, master: { ...base.master, effects: [effect] } });
	const { edit, media } = buildLegacyTracktionEdit(project);
	const item = media.get(source.id);
	assert.ok(item);
	const tone = wavFixture(source.frameCount);
	const input = waveData(tone);
	for (let frame = 0; frame < source.frameCount; frame++) {
		const value = Math.round(16_384 * Math.sin(2 * Math.PI * (frame % 48) / 48));
		input.writeInt16LE(value, frame * 4);
		input.writeInt16LE(value, frame * 4 + 2);
	}
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-filter-preview-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange');
	const output = join(exchangeDirectory, 'output');
	const editPath = join(projectDirectory, 'project.tracktionedit');
	try {
		await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
		await Promise.all([writeFile(join(projectDirectory, item.path), tone), writeFile(editPath, edit)]);
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), mode: 'open' });
		try {
			const render = async (asset: string) => {
				await peer.request({ kind: 'renderPcm', revision: 0, start: 0, end: source.frameCount, asset });
				return waveData(await readFile(join(output, `${asset}.wav`)));
			};
			const baseline = await render('a'.repeat(32));
			const command = { kind: 'setFilterPreview', filterId: tracktionFilterToken(strip, effect.id), control: 'q' } as const;
			await peer.request({ ...command, value: 2 });
			assert.deepEqual(await render('b'.repeat(32)), baseline);
			await peer.request({ kind: 'save', revision: 0 });
			assert.match(await readFile(editPath, 'utf8'), /soundscaperQuality="0\.707"/u);
			await peer.request({ ...command, value: null });
			assert.deepEqual(await render('c'.repeat(32)), baseline);
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

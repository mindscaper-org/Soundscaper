/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';
import { buildLegacyTracktionEdit } from '../../../src/soundscaper/tracktion-legacy-edit.ts';
import { waveData, wavFixture } from './wave_fixture.ts';

void test('a cropped clip rack feeds its long tail without processing another clip on the same track', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const source = { id: 'tone', sampleRate: 48_000, frameCount: 12_000, channelCount: 2 };
	const delay = { id: 'delay', type: 'delay', enabled: true, params: { time: 4.5, mix: 1, feedback: 0 } };
	const project = createSoundscaperProject({ sources: [source],
		tracks: [{ id: 'voice', type: 'audio', clipIds: ['wet', 'dry'] }],
		clips: [
			{ id: 'wet', sourceId: source.id, durationFrames: source.frameCount, sourceDurationFrames: source.frameCount, effects: [delay] },
			{ id: 'dry', sourceId: source.id, timelineStartFrame: 3000, sourceStartFrame: 2000, durationFrames: 4000, sourceDurationFrames: 4000 },
		],
	});
	const { edit, media } = buildLegacyTracktionEdit(project);
	const item = media.get(source.id);
	assert.ok(item);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-clip-rack-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange');
	const output = join(exchangeDirectory, 'output');
	try {
		await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
		await Promise.all([writeFile(join(projectDirectory, item.path), wavFixture(source.frameCount)),
			writeFile(join(projectDirectory, 'project.tracktionedit'), edit)]);
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), mode: 'open' });
		try {
			const offset = 216_000;
			const end = offset + 16_000;
			const asset = 'a'.repeat(32);
			await peer.request({ kind: 'renderPcm', revision: 0, start: 0, end, asset,
				clipInput: { end: 8000, isolateStart: false } });
			const pcm = waveData(await readFile(join(output, `${asset}.wav`)));
			assert.equal(pcm.length, end * 8);
			for (const [frame, gain] of [
				[2500, 0], [4500, 1], [9000, 0],
				[offset + 1000, 1], [offset + 7998, 1], [offset + 8150, 0], [offset + 11_000, 0],
			] as const) {
				assert.ok(Math.abs(pcm.readFloatLE(frame * 8) - gain * .125) < 1e-6, `left at ${frame}`);
				assert.ok(Math.abs(pcm.readFloatLE(frame * 8 + 4) + gain * .0625) < 1e-6, `right at ${frame}`);
			}
			assert.equal((await peer.request({ kind: 'project', offset: 0 })).revision, 0);
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

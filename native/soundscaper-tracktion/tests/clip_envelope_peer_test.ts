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

void test('Tracktion keeps clip envelope gain at surviving samples after an input crop or ripple cut', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const source = { id: 'voice', sampleRate: 48_000, channelCount: 2, frameCount: 22_000 };
	const clipStart = 3000, duration = 18_000;
	const points = [{ frame: 3200, value: .25 }, { frame: 8200, value: 4.5 }, { frame: 14_000, value: .5 }];
	const project = createSoundscaperProject({ sources: [source],
		tracks: [{ id: 'voice', type: 'audio', clipIds: ['clip'] }],
		clips: [{ id: 'clip', sourceId: source.id, timelineStartFrame: clipStart, durationFrames: duration,
			sourceStartFrame: 1800, sourceDurationFrames: duration, envelope: points }],
	});
	const { edit, media } = buildLegacyTracktionEdit(project);
	const item = media.get(source.id);
	assert.ok(item);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-clip-envelope-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange'), output = join(exchangeDirectory, 'output');
	try {
		await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
		await Promise.all([writeFile(join(projectDirectory, item.path), wavFixture(source.frameCount)),
			writeFile(join(projectDirectory, 'project.tracktionedit'), edit)]);
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), mode: 'open' });
		try {
			const render = async (asset: string, revision: number, start: number, end: number, clipEnd?: number) => {
				await peer.request({ kind: 'renderPcm', revision, start, end, asset,
					...(clipEnd !== undefined && { clipInput: { end: clipEnd, isolateStart: true } }) });
				return waveData(await readFile(join(output, asset + '.wav')));
			};
			const full = await render('a'.repeat(32), 0, 0, 22_000);
			const cropped = await render('b'.repeat(32), 0, 6100, 17_100, 15_300);
			const cutStart = 7301, cutEnd = 11_903;
			const cut = await peer.request({ kind: 'deleteRange', revision: 0, mode: 'allTracks', trackId: null, start: cutStart, end: cutEnd });
			const ripple = await render('c'.repeat(32), cut.revision, 0, 22_000 - (cutEnd - cutStart));
			const frames = [4400, 6800, 7000, 7620, 11_200, 12_290, 14_200, 15_297, 16_020, 19_400];
			for (const frame of frames) {
				const gain = gainAt(frame - clipStart, [{ frame: 0, value: 1 }, ...points]);
				check(full, frame, gain);
				if (frame >= 6700 && frame < 17_100) check(cropped, frame - 6100, frame < 15_300 ? gain : 0);
				if (frame < cutStart || frame >= cutEnd + 300) check(ripple, frame < cutStart ? frame : frame - (cutEnd - cutStart), gain);
			}
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

function gainAt(frame: number, points: readonly { frame: number; value: number }[]): number {
	const right = points.findIndex(point => point.frame >= frame);
	if (right < 0) return points.at(-1)!.value;
	const from = points[right - 1]!, to = points[right]!;
	return from.value + (to.value - from.value) * (frame - from.frame) / (to.frame - from.frame);
}

function check(pcm: Buffer, frame: number, gain: number): void {
	assert.ok(Math.abs(pcm.readFloatLE(frame * 8) - gain * .125) < 1e-6, `left at ${frame}`);
	assert.ok(Math.abs(pcm.readFloatLE(frame * 8 + 4) + gain * .0625) < 1e-6, `right at ${frame}`);
}

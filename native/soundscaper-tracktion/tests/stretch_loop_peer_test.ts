/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { withClipLoop } from '../../../src/common/editor/audio-clip-loop.ts';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';
import { buildLegacyTracktionEdit } from '../../../src/soundscaper/tracktion-legacy-edit.ts';
import { waveData, wavFixture } from './wave_fixture.ts';

for (const { sampleRate, sourceFrames, period, pitchCents, reversed, playbackRate, preserveFormants = false, frequency = 440 } of [
	{ sampleRate: 48_000, sourceFrames: 30_000, period: 15_000, pitchCents: 700, reversed: false, playbackRate: 1 },
	{ sampleRate: 48_000, sourceFrames: 30_000, period: 15_000, pitchCents: 700, reversed: false, playbackRate: 2, preserveFormants: true },
	{ sampleRate: 48_000, sourceFrames: 19_200, period: 19_200, pitchCents: -300, reversed: true, playbackRate: 1 },
	{ sampleRate: 44_100, sourceFrames: 24_251, period: 13_238, pitchCents: -300, reversed: false, playbackRate: 2 },
	{ sampleRate: 12_000, sourceFrames: 12_000, period: 38_400, pitchCents: 1200, reversed: true, playbackRate: 1, frequency: 4100 },
]) {
	void test(`Tracktion matches stretched cycles over 1,000 repeats at ${sampleRate} Hz (reverse=${reversed}, transport=${playbackRate}, formants=${preserveFormants})`, async () => {
		const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
		assert.ok(executable);
		const projectRate = 48_000;
		const source = { id: 'source', sampleRate, frameCount: 48_000, channelCount: 2 };
		const offset = 1_218, secondStart = 3 * period;
		const clip = { sourceId: source.id, sourceStartFrame: 4_800, sourceDurationFrames: sourceFrames,
			speedRatio: (sourceFrames * projectRate) / (period * sampleRate), pitchCents, reversed, preserveFormants };
		const project = createSoundscaperProject({ sampleRate: projectRate, sources: [source],
			tracks: [{ id: 'keys', type: 'audio', clipIds: ['short', 'long'] }], clips: [
				{ ...clip, id: 'short', timelineStartFrame: 0, durationFrames: period * 2,
					opaqueExtensions: withClipLoop({}, { periodFrames: period, offsetFrames: 0 }) },
				{ ...clip, id: 'long', timelineStartFrame: secondStart, durationFrames: period * 1_000,
					opaqueExtensions: withClipLoop({}, { periodFrames: period, offsetFrames: offset }) },
			],
		});
		const { edit, media } = buildLegacyTracktionEdit(project, { timelineOnly: true, playbackRate });
		const item = media.get(source.id);
		assert.ok(item);
		const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-stretch-loop-'));
		const projectDirectory = join(root, 'project');
		const exchangeDirectory = join(root, 'exchange'), output = join(exchangeDirectory, 'output');
		try {
			const wave = wavFixture(source.frameCount);
			wave.writeUInt32LE(sampleRate, 24);
			wave.writeUInt32LE(sampleRate * 4, 28);
			for (let frame = 0; frame < source.frameCount; frame++) {
				const sample = Math.round(Math.sin(2 * Math.PI * frame * frequency / sampleRate) * 8192);
				wave.writeInt16LE(sample, 44 + frame * 4);
				wave.writeInt16LE(Math.round(-sample / 2), 46 + frame * 4);
			}
			await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
			await Promise.all([writeFile(join(projectDirectory, item.path), wave), writeFile(join(projectDirectory, 'project.tracktionedit'), edit)]);
			const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), mode: 'open' });
			try {
				const render = async (asset: string, from: number, end: number) => {
					await peer.request({ kind: 'renderPcm', revision: 0, start: from, end, asset });
					const pcm = waveData(await readFile(join(output, asset + '.wav')));
					assert.equal(pcm.length, (end - from) * 8);
					const left = new Float32Array(end - from);
					for (let frame = 0; frame < left.length; frame++) left[frame] = pcm.readFloatLE(frame * 8);
					return left;
				};
				const cycle = period / playbackRate;
				const early = await render('a'.repeat(32), 0, 2 * cycle);
				assert.ok(Math.max(...early.slice(1_000, 4_000)) > .05, 'The stretched period is audible.');
				const pitched = early.slice(1_000, 5_800);
				const crossings = pitched.filter((sample, index) => index > 0 && pitched[index - 1]! <= 0 && sample > 0).length;
				const expected = frequency * 2 ** (pitchCents / 1_200) * playbackRate;
				assert.ok(Math.abs(crossings * 10 - expected) <= 16, `Expected ${expected} Hz, measured ${crossings * 10} Hz`);
				for (let frame = 100; frame < cycle; frame++) assertClose(early[frame + cycle], early[frame], frame);
				const start = (secondStart + 509 * period) / playbackRate - 150;
				const late = await render('b'.repeat(32), start, start + cycle + 200);
				for (let frame = 200; frame < late.length; frame++) {
					const phase = (offset / playbackRate - 150 + frame) % cycle;
					assertClose(late[frame], early[cycle + phase], frame);
				}
			} finally { await peer.close(); }
		} finally { await rm(root, { recursive: true, force: true }); }
	});
}

function assertClose(actual: number | undefined, expected: number | undefined, frame: number): void {
	assert.ok(actual !== undefined && expected !== undefined && Math.abs(actual - expected) < 3e-6,
		`Frame ${frame}: expected ${expected}, received ${actual}`);
}

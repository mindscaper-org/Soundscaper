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
import { pcm16Fixture, waveData, wavFixture } from './wave_fixture.ts';

for (const { reversed, playbackRate, linkedRate, sourceSpan = 12_000, sourceRate = 48_000 } of [
	{ reversed: false, playbackRate: 1, linkedRate: 1 },
	{ reversed: true, playbackRate: 1, linkedRate: 1 },
	{ reversed: false, playbackRate: 2, linkedRate: 1 },
	{ reversed: true, playbackRate: 1, linkedRate: 2 },
	{ reversed: false, playbackRate: .5, linkedRate: 1 },
	{ reversed: false, playbackRate: 1, linkedRate: 1, sourceSpan: 1 },
	{ reversed: true, playbackRate: .5, linkedRate: 1, sourceSpan: 8 },
	{ reversed: false, playbackRate: 1, linkedRate: 1, sourceSpan: 11_025, sourceRate: 44_100 },
]) {
	void test(`Tracktion keeps the phase of a ${sourceSpan}-frame loop at ${sourceRate} Hz (reverse=${reversed}, playback=${playbackRate}, linked=${linkedRate})`, async () => {
		const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
		assert.ok(executable);
		const sampleRate = 48_000;
		const source = { id: 'voice', sampleRate: sourceRate, channelCount: 2, frameCount: 32_000 };
		const sourceStart = 3_600, span = sourceSpan;
		const period = span * sampleRate / sourceRate / linkedRate, length = 31_800, start = 2_400;
		const phase = (3_336 / linkedRate) % period;
		const project = createSoundscaperProject({ sampleRate, sources: [source],
			tracks: [{ id: 'voice', type: 'audio', clipIds: ['clip'] }],
			clips: [{ id: 'clip', sourceId: source.id, timelineStartFrame: start, durationFrames: length, reversed,
				sourceStartFrame: sourceStart, sourceDurationFrames: span, speedRatio: linkedRate, linkPitchAndTempo: linkedRate !== 1,
				opaqueExtensions: withClipLoop({}, { periodFrames: period, offsetFrames: phase }) }],
		});
		const { edit, media } = buildLegacyTracktionEdit(project, { playbackRate });
		const item = media.get(source.id);
		assert.ok(item);
		const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-clip-loop-'));
		const projectDirectory = join(root, 'project');
		const exchangeDirectory = join(root, 'exchange'), output = join(exchangeDirectory, 'output');
		try {
			const wave = wavFixture(source.frameCount);
			wave.writeUInt32LE(sourceRate, 24);
			wave.writeUInt32LE(sourceRate * 4, 28);
			for (let frame = 0; frame < source.frameCount; frame++) {
				wave.writeInt16LE(sample(frame), 44 + frame * 4);
				wave.writeInt16LE(-sample(frame) / 2, 46 + frame * 4);
			}
			await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
			await Promise.all([writeFile(join(projectDirectory, item.path), wave), writeFile(join(projectDirectory, 'project.tracktionedit'), edit)]);
			const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), mode: 'open' });
			try {
				const render = async (asset: string, from: number, end: number) => {
					await peer.request({ kind: 'renderPcm', revision: 0, start: from, end, asset });
					return waveData(await readFile(join(output, asset + '.wav')));
				};
				const timelineStart = start / playbackRate;
				const boundary = (period - phase) / playbackRate;
				const cropStart = timelineStart + boundary - 100;
				const full = await render('a'.repeat(32), 0, timelineStart + length / playbackRate);
				const crop = await render('b'.repeat(32), cropStart, cropStart + 1_500);
				assert.equal(full.byteLength, (timelineStart + length / playbackRate) * 8);
				for (const offset of [500, boundary - 1, boundary, boundary + 1, boundary + 311, boundary + period / playbackRate]) {
					const loopFrame = (phase + offset * playbackRate) * span / period % span;
					const whole = Math.floor(loopFrame);
					const first = sourceStart + (reversed ? span - 1 - whole : whole);
					const next = (whole + 1) % span;
					const second = sourceStart + (reversed ? span - 1 - next : next);
					const expected = (sample(first) + (sample(second) - sample(first)) * (loopFrame - whole)) / 32_768;
					const frame = timelineStart + offset;
					assertSample(full, frame, expected);
					if (frame >= cropStart + 40 && frame < cropStart + 1_500) assertSample(crop, frame - cropStart, expected);
				}
			} finally { await peer.close(); }
		} finally { await rm(root, { recursive: true, force: true }); }
	});
}

test('Tracktion filters a high-clock source loop and keeps its reversed trim and fractional speed', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const sampleRate = 48_000, sourceRate = 96_000, sourceStartFrame = 7_200, sourceDurationFrames = 96_000;
	const periodFrames = 32_000, offsetFrames = 5_000, length = 64_000, speedRatio = 1.5;
	const source = { id: 'voice', sampleRate: sourceRate, frameCount: 144_000, channelCount: 1 };
	const project = createSoundscaperProject({ sampleRate, sources: [source],
		tracks: [{ id: 'track', clipIds: ['clip'] }],
		clips: [{ id: 'clip', sourceId: source.id, sourceStartFrame, sourceDurationFrames, durationFrames: length,
			reversed: true, speedRatio, linkPitchAndTempo: true, opaqueExtensions: withClipLoop({}, { periodFrames, offsetFrames }) }] });
	const { edit, media } = buildLegacyTracktionEdit(project, { timelineOnly: true });
	const asset = media.get(source.id);
	assert.ok(asset);
	const pcm = new Float32Array(source.frameCount);
	for (let frame = 0; frame < sourceDurationFrames; frame++) {
		const phase = 2 * Math.PI * frame / sourceRate;
		pcm[sourceStartFrame + frame] = .2 * (Math.sin(1_000 * phase) + Math.sin(35_000 * phase));
	}
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-bandlimited-loop-'));
	const projectDirectory = join(root, 'project'), exchangeDirectory = join(root, 'exchange');
	try {
		await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(join(exchangeDirectory, 'output'), { recursive: true })]);
		await Promise.all([writeFile(join(projectDirectory, 'project.tracktionedit'), edit),
			writeFile(join(projectDirectory, asset.path), pcm16Fixture([pcm], sourceRate))]);
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), mode: 'open' });
		try {
			const id = 'a'.repeat(32);
			await peer.request({ kind: 'renderPcm', revision: 0, start: 0, end: length, asset: id });
			const rendered = waveData(await readFile(join(exchangeDirectory, 'output', id + '.wav')));
			assert.equal(rendered.byteLength, length * 8);
			for (const first of [500, periodFrames - offsetFrames + 500]) {
				let maximumError = 0;
				for (let frame = first; frame < first + 2_000; frame++) {
					const phase = sourceDurationFrames - 1 - ((frame + offsetFrames) % periodFrames) * 3;
					const expected = .2 * Math.SQRT1_2 * Math.sin(2 * Math.PI * 1_000 * phase / sourceRate);
					maximumError = Math.max(maximumError, Math.abs(rendered.readFloatLE(frame * 8) - expected));
				}
				assert.ok(maximumError < .001, `the loop differed from its phase-aligned filtered tone by ${maximumError}`);
			}
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

function sample(frame: number): number {
	return ((frame * 97 % 601) - 300) * 32;
}

function assertSample(pcm: Buffer, frame: number, expected: number): void {
	const left = pcm.readFloatLE(frame * 8);
	const right = pcm.readFloatLE(frame * 8 + 4);
	assert.ok(Math.abs(left - expected) < 1e-6, `left frame ${frame}, expected ${expected}, received ${left}`);
	assert.ok(Math.abs(right + expected / 2) < 1e-6, `right frame ${frame}, expected ${-expected / 2}, received ${right}`);
}

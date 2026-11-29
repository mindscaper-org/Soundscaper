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

for (const useVcas of [false, true]) void test(`Tracktion renders track and master gain after a cold seek${useVcas ? ' with overlapping VCAs' : ''}`, async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const source = { id: 'tone', sampleRate: 48_000, frameCount: 24_000, channelCount: 2 };
	const base = createSoundscaperProject({ sampleRate: 48_000, sources: [source],
		tracks: [{ id: 'track', type: 'audio', clipIds: ['clip'] }],
		clips: [{ id: 'clip', sourceId: source.id, durationFrames: source.frameCount, sourceDurationFrames: source.frameCount }],
		automationLanes: [
			{ id: 'track-gain', address: { kind: 'strip', strip: { kind: 'track', id: 'track' }, parameterId: 'gain' },
				timebase: 'absolute-samples', points: [{ id: 'first', position: 0, value: .5 },
					{ id: 'last', position: 24_000, value: 2.5 }], segments: [{ kind: 'linear' }] },
			{ id: 'master-gain', address: { kind: 'strip', strip: { kind: 'master' }, parameterId: 'gain' },
				timebase: 'absolute-samples', points: [{ id: 'first', position: 0, value: .2 },
					{ id: 'last', position: 24_000, value: .8 }], segments: [{ kind: 'linear' }] },
		],
	});
	const project = useVcas ? createSoundscaperProject({ ...base, mixer: { ...base.mixer, vcas: [
		{ id: 'vca-a', name: 'Group control', gain: .5, mute: false, members: [{ kind: 'track', id: 'track' }, { kind: 'master' }] },
		{ id: 'vca-b', name: 'Track control', gain: .5, mute: false, members: [{ kind: 'track', id: 'track' }] },
	] } }) : base;
	const { edit, media } = buildLegacyTracktionEdit(project);
	const item = media.get(source.id);
	assert.ok(item);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-fader-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange');
	const output = join(exchangeDirectory, 'output');
	try {
		await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
		await Promise.all([writeFile(join(projectDirectory, item.path), wavFixture(source.frameCount)),
			writeFile(join(projectDirectory, 'project.tracktionedit'), edit)]);
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory,
			stateDirectory: join(root, 'state'), mode: 'open' });
		try {
			const asset = 'a'.repeat(32);
			const start = 3511, end = 17_123;
			await peer.request({ kind: 'renderPcm', revision: 0, start, end, asset });
			const pcm = waveData(await readFile(join(output, `${asset}.wav`)));
			assert.equal(pcm.length, (end - start) * 8);
			for (let frame = start; frame < end; frame++) {
				const progress = frame / source.frameCount;
				const expected = .125 * (.5 + 2 * progress) * (.2 + .6 * progress) * (useVcas ? .125 : 1);
				const offset = (frame - start) * 8;
				assert.ok(Math.abs(pcm.readFloatLE(offset) - expected) < 1e-7, `left at ${frame}: ${pcm.readFloatLE(offset)}`);
				assert.ok(Math.abs(pcm.readFloatLE(offset + 4) + expected / 2) < 1e-7, `right at ${frame}: ${pcm.readFloatLE(offset + 4)}`);
			}
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

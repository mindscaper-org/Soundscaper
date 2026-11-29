/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';
import { buildLegacyTracktionEdit } from '../../../src/soundscaper/tracktion-legacy-edit.ts';
import { TRACKTION_EQ_SPECTRUM_SIZE, tracktionParametricEqId, tracktionParametricEqSettings } from '../../../src/soundscaper/tracktion-parametric-eq-contract.ts';
import { pcm16Fixture } from './wave_fixture.ts';

test('Tracktion Parametric EQ applies live gain, auditions a band and measures both audio taps', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const sampleRate = 48_000;
	const params = { outputGain: 0, bands: [{ id: 'low-tone', enabled: true, type: 'peaking', frequency: 125, gain: 0, q: 4, slope: 12 }] };
	const eqId = tracktionParametricEqId('track', 'programme', 'eq');
	const frequencyBin = 96;
	const frameCount = 3 * sampleRate;
	const signal = Float32Array.from({ length: frameCount }, (_, frame) =>
		Math.round(4608 * Math.sin(2 * Math.PI * frequencyBin * frame / TRACKTION_EQ_SPECTRUM_SIZE)) / 32768);
	const project = createSoundscaperProject({ sampleRate,
		sources: [{ id: 'audio', sampleRate, frameCount, channelCount: 2 }],
		tracks: [{ id: 'programme', type: 'audio', clipIds: ['clip'], effects: [{ id: 'eq', type: 'eq', params }] }],
		clips: [{ id: 'clip', sourceId: 'audio', durationFrames: frameCount, sourceDurationFrames: frameCount }],
	});
	const { edit, media } = buildLegacyTracktionEdit(project);
	const item = media.get('audio');
	assert.ok(item);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-eq-'));
	const projectDirectory = join(root, 'edit');
	try {
		await mkdir(join(projectDirectory, 'media'), { recursive: true });
		const opposite = signal.map(value => -value);
		await Promise.all([writeFile(join(projectDirectory, item.path), pcm16Fixture([signal, opposite], sampleRate)),
			writeFile(join(projectDirectory, 'project.tracktionedit'), edit)]);
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory: join(root, 'exchange'),
			stateDirectory: join(root, 'state'), mode: 'open' });
		try {
			let ready = await peer.request({ kind: 'prepareHostedOutput', sampleRate });
			for (let attempt = 0; !ready.ready && attempt < 100; attempt++) {
				await setTimeout(20);
				ready = await peer.request({ kind: 'prepareHostedOutput', sampleRate });
			}
			assert.equal(ready.ready, true);
			assert.equal((await peer.request({ kind: 'play', frame: 0 })).playing, true);
			assert.equal(await peer.request({ kind: 'readParametricEqSpectrum', eqId }), null);
			async function tapLevels() {
				for (let index = 0; index < 10; index++) {
					const pcm = await peer.request({ kind: 'readHostedOutput', blocks: 16 });
					assert.ok(pcm.frames > 0);
				}
				const spectrum = await peer.request({ kind: 'readParametricEqSpectrum', eqId });
				assert.ok(spectrum);
				assert.equal(spectrum.sampleRate, sampleRate);
				const bins = Buffer.from(spectrum.bins, 'base64');
				return { dry: bins.readFloatLE(frequencyBin * 4),
					wet: bins.readFloatLE((TRACKTION_EQ_SPECTRUM_SIZE / 2 + frequencyBin) * 4) };
			}
			const initial = await tapLevels();
			assert.ok(initial.dry > -35, 'opposite programme polarities still produce a spectrum');
			assert.equal(initial.wet, initial.dry, 'the neutral EQ is transparent');
			const settings = tracktionParametricEqSettings({ ...params, outputGain: 6 }, 'eq');
			await peer.request({ kind: 'setParametricEq', eqId, settings, immediate: false });
			const boosted = await tapLevels();
			assert.ok(Math.abs(boosted.wet - boosted.dry - 6) < .001);
			await peer.request({ kind: 'auditionParametricEqBand', eqId, bandId: 'low-tone' });
			const auditioned = await tapLevels();
			assert.ok(auditioned.wet < auditioned.dry - 20);
			await peer.request({ kind: 'auditionParametricEqBand', eqId, bandId: null });
			const restored = await tapLevels();
			assert.ok(Math.abs(restored.wet - restored.dry - 6) < .001);
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

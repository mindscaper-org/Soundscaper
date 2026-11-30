/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';

import { createTracktionAiDenoiseInstance } from '../../../desktop/tracktion-ai-denoise.ts';
import { createTracktionOfflineRender } from '../../../desktop/tracktion-offline-effects.ts';
import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { AI_DENOISE_HOP } from '../../../src/common/editor/first-party-effects/ai-denoise/contract.ts';
import { createAudioSource } from '../../../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';
import { buildLegacyTracktionEdit } from '../../../src/soundscaper/tracktion-legacy-edit.ts';
import { renderLegacyRouting } from './routing_render_fixture.ts';
import { pcm16Fixture } from './wave_fixture.ts';

for (const [scope, rate, width] of [['clip', 44_100, 1], ['track', 48_000, 2], ['master', 96_000, 2]] as const) {
	test(`Tracktion compensates a ${width}-channel AI Denoise ${scope} insert at ${rate} Hz`, async () => {
		const frames = Math.round(rate / 2);
		const source = createAudioSource({ id: 'voice', sampleRate: rate, channelCount: width, frameCount: frames });
		const inputs = Array.from({ length: width }, (_, channel) =>
			Float32Array.from({ length: frames }, (_, frame) => {
				const value = .25 * Math.sin(2 * Math.PI * (channel === 0 ? 440 : 713) * frame / rate);
				return Math.round(value * 32768) / 32768;
			}));
		const effect = { id: 'denoise', type: 'ai-denoise', enabled: true, params: {} };
		const project = createSoundscaperProject({ sampleRate: rate, sources: [source],
			clips: [{ id: 'voice-clip', sourceId: source.id, durationFrames: frames, effects: scope === 'clip' ? [effect] : [] }],
			tracks: [{ id: 'voice-track', clipIds: ['voice-clip'], effects: scope === 'track' ? [effect] : [] }],
			master: { effects: scope === 'master' ? [effect] : [] },
		});
		const wave = pcm16Fixture(inputs, rate);
		let opened = 0, closed = 0, hops = 0;
		const rendered = await renderLegacyRouting(project, source, 0, frames, { wave, denoise: async (channels, sampleRate) => {
			opened++;
			assert.equal(channels, width);
			assert.equal(sampleRate, rate);
			let previous: Float32Array[] | undefined;
			return createTracktionAiDenoiseInstance({
				async process(block) {
					assert.equal(block.sequence, hops++);
					const prior = previous;
					previous = block.input.map(plane => plane.map(sample => sample * .5));
					for (const [index, output] of block.output.entries()) if (prior) output.set(prior[index]!);
					return { ...block, outputFrames: prior ? AI_DENOISE_HOP : 0 };
				},
				async reset() { throw new Error('The offline insert must stay on one timeline.'); },
				async close() { closed++; },
			}, rate, channels);
		} });
		const dry = await renderLegacyRouting(createSoundscaperProject({ ...project,
			clips: project.clips.map(clip => ({ ...clip, effects: [] })),
			tracks: project.tracks.map(track => ({ ...track, effects: [] })), master: { effects: [] },
		}), source, 0, frames, { wave });
		assert.equal(opened, 1);
		assert.equal(closed, 1);
		assert.ok(hops >= 48);
		let sum = 0, checked = 0;
		for (let frame = Math.round(.02 * rate); frame < frames - Math.round(.02 * rate); frame++) {
			for (let channel = 0; channel < 2; channel++) {
				const offset = (frame * 2 + channel) * 4;
				sum += (rendered.readFloatLE(offset) - dry.readFloatLE(offset) * .5) ** 2;
				checked++;
			}
		}
		assert.ok(Math.sqrt(sum / checked) < .001, `PDC output RMS difference ${Math.sqrt(sum / checked)}`);
	});
}

test('the hosted live graph resets the denoiser on seek and retires the model on Stop', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-live-model-'));
	const projectDirectory = join(root, 'project');
	const sampleRate = 48_000;
	const source = createAudioSource({ id: 'voice', sampleRate, channelCount: 2, frameCount: sampleRate });
	const project = createSoundscaperProject({ sampleRate, sources: [source],
		clips: [{ id: 'voice-clip', sourceId: source.id, durationFrames: sampleRate }],
		tracks: [{ id: 'voice-track', clipIds: ['voice-clip'],
			effects: [{ id: 'denoise', type: 'ai-denoise', enabled: true, params: {} }] }],
	});
	const { edit, media } = buildLegacyTracktionEdit(project, { desktopHosted: true });
	const audio = media.get(source.id);
	assert.ok(audio);
	try {
		await mkdir(join(projectDirectory, 'media'), { recursive: true });
		await Promise.all([
			writeFile(join(projectDirectory, audio.path), pcm16Fixture([
				new Float32Array(sampleRate).fill(.125), new Float32Array(sampleRate).fill(-.25),
			], sampleRate)),
			writeFile(join(projectDirectory, 'project.tracktionedit'), edit),
		]);
		let opened = 0, closed = 0, reset = 0;
		const peer = launchTracktionPeer({ executable, projectDirectory, stateDirectory: join(root, 'state'),
			exchangeDirectory: join(root, 'exchange'), mode: 'open' },
		scope => createTracktionOfflineRender(undefined, undefined, scope, async (channels, rate) => {
			assert.equal(channels, 2);
			assert.equal(rate, sampleRate);
			opened++;
			return {
				latencyFrames: 0,
				async process(input, output) {
					output[0].set(input[0].map(value => value * .5));
					output[1].set(input[1].map(value => value * .5));
				},
				async reset() { reset++; },
				async close() { closed++; },
			};
		}));
		try {
			let ready = await peer.request({ kind: 'prepareHostedOutput', sampleRate });
			for (let attempt = 0; !ready.ready && attempt < 100; attempt++) {
				await setTimeout(20);
				ready = await peer.request({ kind: 'prepareHostedOutput', sampleRate });
			}
			assert.equal(ready.ready, true);
			assert.equal(await peer.request({ kind: 'preparePlaybackEffects' }), true);
			assert.equal((await peer.request({ kind: 'play', frame: 0 })).playing, true);
			for (let block = 0; block < 4; block++) await peer.request({ kind: 'readHostedOutput', blocks: 8 });
			assert.equal(reset, 0);
			await peer.request({ kind: 'seek', frame: 14_000 });
			await peer.request({ kind: 'readHostedOutput', blocks: 8 });
			assert.equal(reset, 1);
			assert.equal((await peer.request({ kind: 'stop' })).playing, false);
			assert.deepEqual({ opened, closed }, { opened: 1, closed: 1 });
			assert.equal(await peer.request({ kind: 'preparePlaybackEffects' }), true);
			assert.equal((await peer.request({ kind: 'play', frame: 0 })).playing, true);
			await peer.request({ kind: 'stop' });
			assert.deepEqual({ opened, closed }, { opened: 2, closed: 2 });
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createMidiClip, createMidiTrack } from '../../../src/common/editor/midi-factory.ts';
import { createAudioSource } from '../../../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';
import { renderLegacyRouting } from './routing_render_fixture.ts';
import { pcm16Fixture } from './wave_fixture.ts';

const rate = 48_000;
const frames = 72_000;
const source = createAudioSource({ id: 'voice', sampleRate: rate, channelCount: 2, frameCount: frames });
const inputs = [1, -.75].map(gain => Float32Array.from({ length: frames }, (_, frame) => {
	const sample = frame < 480 ? 0 : gain * .28 * Math.sin(2 * Math.PI * frame * 450 / rate);
	return Math.round(sample * 32768) / 32768;
}));
const guide = createAudioSource({ id: 'guide-source', sampleRate: rate, channelCount: 1, frameCount: frames });
const guideClip = createMidiClip({ id: 'notes', sourceId: guide.id, sourceDurationFrames: frames, durationFrames: frames, notes: [
	{ id: 'first', pitch: 71, startFrame: 0, durationFrames: 29_000, velocity: 100, channel: 0 },
	{ id: 'second', pitch: 67, startFrame: 47_000, durationFrames: 25_000, velocity: 100, channel: 0 },
] });

async function render(scope: 'track' | 'clip' | 'master', guided: boolean, amount: number) {
	const effect = { id: 'pitch', type: 'auto-tune', enabled: true,
		params: { retune: 0, amount, controlTrackId: guided ? 'guide' : '' } };
	const prefix = guided ? [{ id: 'clicks', type: 'audacity-click-removal', enabled: true,
		params: { threshold: 900, maximumWidth: 20 } }] : [];
	const project = createSoundscaperProject({ sampleRate: rate, sources: guided ? [source, guide] : [source],
		clips: [{ id: 'voice-clip', sourceId: source.id, durationFrames: frames, effects: scope === 'clip' ? [effect] : [] },
			...(guided ? [guideClip] : [])],
		tracks: [{ id: 'voice-track', name: 'Voice', clipIds: ['voice-clip'], effects: scope === 'track' ? [...prefix, effect] : [] },
			...(guided ? [createMidiTrack({ id: 'guide', name: 'Guide', clipIds: [guideClip.id], instrument: 'sine', mute: true })] : [])],
		master: { effects: scope === 'master' ? [effect] : [] },
	});
	const result = await renderLegacyRouting(project, source, 0, frames,
		{ wave: pcm16Fixture(inputs, rate), additionalWaves: guided ? new Map([[guide.id, pcm16Fixture([new Float32Array(frames)], rate)]]) : undefined });
	return inputs.map((_, channel) => Float32Array.from({ length: frames }, (_, frame) => result.readFloatLE((frame * 2 + channel) * 4)));
}

function frequency(samples: Float32Array, start: number, end: number) {
	const crossings: number[] = [];
	for (let frame = start + 1; frame < end; frame++) {
		const left = samples[frame - 1]!, right = samples[frame]!;
		if (left <= 0 && right > 0) crossings.push(frame - 1 - left / (right - left));
	}
	assert.ok(crossings.length > 30);
	return (crossings.length - 1) * rate / (crossings.at(-1)! - crossings[0]!);
}

test('Tracktion clip pitch correction moves the vocal to A and retains its stereo channels', async () => {
	for (const plane of await render('clip', false, 100)) {
		const pitch = frequency(plane, 14_000, 64_000);
		assert.ok(Math.abs(pitch - 440) < .8, `corrected pitch was ${pitch}`);
	}
});

test('Tracktion follows the muted MIDI guide through its notes and gap after an upstream insert', async () => {
	for (const plane of await render('track', true, 100)) {
		for (const [start, end, target] of [[14_000, 24_000, 493.883], [37_000, 45_000, 450], [58_000, 69_000, 391.995]] as const) {
			const pitch = frequency(plane, start, end);
			assert.ok(Math.abs(pitch - target) < .9, `guide target ${target}, got ${pitch}`);
		}
	}
});

test('Tracktion compensates transparent Automatic pitch correction on the Master sample for sample', async () => {
	for (const [channel, plane] of (await render('master', false, 0)).entries()) {
		assert.ok(plane.every((sample, frame) => Math.abs(sample - inputs[channel]![frame]!) < 1e-7));
	}
});

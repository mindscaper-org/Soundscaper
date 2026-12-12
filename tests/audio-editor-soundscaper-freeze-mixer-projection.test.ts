/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createEffect } from '../src/common/editor/effects.js';
import type { MixerEdgeV21 } from '../src/common/editor/mixer-graph-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperAudioFreezeActions } from '../src/soundscaper/editor-audio-track-freeze-actions.ts';
import { createSoundscaperAudioTrackFreezePlaybackService } from '../src/soundscaper/editor-audio-track-freeze-playback.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperPlaybackProjectService } from '../src/soundscaper/editor-project-playback.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

void test('frozen playback and both deliveries normalize unchanged mixer routes once', async context => {
	const { current, playback } = await freezeFixture(context, []);
	const assignments = current.mixer.edges.filter(edge => edge.kind === 'assignment');
	assert.ok(assignments.length > 0);
	const freeze = Object.freeze;
	let normalizedAssignments = 0;
	const observedFreeze = context.mock.method(Object, 'freeze', (value: unknown) => {
		if (value && typeof value === 'object' && 'kind' in value && value.kind === 'assignment'
			&& new Error().stack?.includes('at projectVerifiedFreezes')) normalizedAssignments += 1;
		return freeze(value);
	});
	try {
		for (const project of [playback.projectForPlayback(current), playback.projectForAudioRenderedFallbackDelivery(current),
			playback.projectForVideoRenderedFallbackDelivery(current)]) {
			assert.deepEqual(project.requiredAudioSourceIds, ['retained-source']);
			assert.deepEqual(project.project.mixer, current.mixer);
			assert.ok(Object.isFrozen(project.project.mixer.edges));
		}
	} finally { observedFreeze.mock.restore(); }
	assert.equal(normalizedAssignments, assignments.length * 3);
});

void test('Freeze projection removes only sidechains whose target rack was replaced', async context => {
	const sidechains: MixerEdgeV21[] = ['voice', 'guide'].map(trackId => ({
		id: `${trackId}-key`, kind: 'sidechain', source: { kind: 'track', id: trackId === 'voice' ? 'guide' : 'voice' },
		destination: { kind: 'effect-sidechain', strip: { kind: 'track', id: trackId }, effectId: `${trackId}-limiter` },
		position: 'pre-fader', level: 1, enabled: false, channelMap: [],
	}));
	const { current, playback } = await freezeFixture(context, sidechains);
	const { project, requiredAudioSourceIds } = playback.projectForPlayback(current);
	assert.deepEqual(requiredAudioSourceIds, ['retained-source']);
	assert.deepEqual(project.mixer.edges, current.mixer.edges.filter(edge => edge.id !== 'voice-key'));
	assert.deepEqual(current.mixer.edges.filter(edge => edge.kind === 'sidechain'), sidechains);
	assert.ok(Object.isFrozen(project.mixer.edges));
});

async function freezeFixture(context: TestContext, sidechains: readonly MixerEdgeV21[]) {
	const sampleRate = 48_000;
	const source = createAudioSource({ id: 'samples', frameCount: 48, channelCount: 1, sampleRate });
	const clip = createAudioClip({ id: 'clip', sourceId: source.id, durationFrames: 48 });
	const tracks = ['voice', 'guide'].map(id => createAudioTrack({ id, clipIds: id === 'voice' ? [clip.id] : [],
		effects: [createEffect('limiter', { id: `${id}-limiter` })],
	}));
	const store = createSoundscaperEphemeralProjectStore();
	const playback = createSoundscaperAudioTrackFreezePlaybackService(createSoundscaperPlaybackProjectService(), store);
	context.after(async () => { playback.dispose(); await store.close(); });
	const pcm = Float32Array.from({ length: 48 }, (_, index) => index === 0 ? -0 : index / 48);
	await store.writeAudioBuffer(source.storageKey, { sampleRate, numberOfChannels: 1, length: 48, getChannelData: () => pcm }, source);
	let current = createSoundscaperProject({ id: 'freeze-mixer-projection', tracks, sources: [source], clips: [clip] });
	if (sidechains.length) current = applySoundscaperProjectCommand(current, {
		type: 'mixer-graph/set', expected: { ...current.mixer }, mixer: { ...current.mixer, edges: [...current.mixer.edges, ...sidechains] },
	});
	const binding = createSoundscaperAudioFreezeActions({ store, playback }, {
		get project() { return current; },
		actions: { edit: { commit(command) { current = applySoundscaperProjectCommand(current, command); return current; } } },
	}, { createId: kind => `retained-${kind}`, createRenderEngine: () => ({
		loadProject() {},
		async renderTrack(_trackId, options) {
			const output = new Float32Array(Number(options?.outputFrames));
			output.set(pcm);
			return { channels: [output] };
		},
		async dispose() {},
	}) });
	try { await binding.actions.freeze('voice'); }
	finally { await binding.dispose(); }
	return { current, playback };
}

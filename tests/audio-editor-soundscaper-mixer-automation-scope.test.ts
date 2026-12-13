/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { AudioEditorCommand } from '../src/common/editor/commands/protocol.ts';
import type { EngineAudioContext } from '../src/common/editor/engine/public-api.ts';
import { createAudioEditorEngine } from '../src/common/editor/engine/runtime-class.ts';
import { ENGINE_EMIT_POSITION } from '../src/common/editor/engine/runtime-symbols.ts';
import type { EngineRuntimeHost } from '../src/common/editor/engine/runtime-types.ts';
import type { EngineProject } from '../src/common/editor/engine/types.ts';
import { createDefaultMixerGraphV21, type MixerEdgeV21, type MixerStripV21 } from '../src/common/editor/mixer-graph-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperAutomationControllerBinding, resolveSoundscaperAutomationTarget } from '../src/soundscaper/editor-automation-controller.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { MockAudioBuffer, MockAudioContext } from './helpers/mock-audio-context.js';

const SAMPLE_RATE = 48_000;
const FRAMES = 1_024;

void test('Touch on a reopened mixer group avoids copying unrelated sends and cues', async context => {
	const sender = createSoundscaperEphemeralProjectStore();
	const recipient = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await Promise.all([sender.close(), recipient.close()]); });
	const voice = createAudioSource({ id: 'dialogue-source', sampleRate: SAMPLE_RATE, frameCount: FRAMES, channelCount: 2 });
	const pcm = [Float32Array.from({ length: FRAMES }, (_, frame) => frame === 0 ? -0 : (frame % 23 - 11) / 32),
		Float32Array.from({ length: FRAMES }, (_, frame) => (frame % 13 - 6) / 16)];
	const writer = await sender.beginSourceWrite(voice.storageKey, voice);
	await writer.write(pcm);
	await writer.commit();
	const clip = createAudioClip({ id: 'dialogue-clip', sourceId: voice.id, durationFrames: FRAMES });
	const track = createAudioTrack({ id: 'dialogue', clipIds: [clip.id] });
	const defaultGraph = createDefaultMixerGraphV21([{ id: track.id, channelCount: 2 }], 2);
	const group = mixerStrip('programme', 0.75);
	const sends = Array.from({ length: 64 }, (_, index) => mixerStrip(`send-${String(index)}`, 0.5));
	const cues = Array.from({ length: 64 }, (_, index) => mixerStrip(`cue-${String(index)}`, 0.125));
	const groupRef = { kind: 'mixer-node', id: group.id } as const;
	const toGroup = defaultGraph.edges.map((edge): MixerEdgeV21 => edge.source.kind === 'track' ? { ...edge, destination: groupRef } : edge);
	const returns = [group, ...sends, ...cues].map((bus): MixerEdgeV21 => ({ id: `${bus.id}:master`,
		kind: 'assignment', source: { kind: 'mixer-node', id: bus.id }, destination: { kind: 'master' }, position: 'post-fader',
		level: 1, enabled: true, channelMap: [0, 1],
	}));
	const original = createSoundscaperProject({ id: 'mixer-automation-scope', sampleRate: SAMPLE_RATE,
		sources: [voice], tracks: [track], clips: [clip],
		mixer: { ...defaultGraph, groups: [group], sends, cues, edges: [...toGroup, ...returns] },
		automationLanes: [group, sends.at(-1)!, cues.at(-1)!].map(bus => ({ id: `${bus.id}-gain`, timebase: 'absolute-samples',
			address: { kind: 'strip', strip: { kind: 'mixer-node', id: bus.id }, parameterId: 'gain' },
			points: [{ id: `${bus.id}-opening`, position: 0, value: bus.gain / 2 },
				{ id: `${bus.id}-ending`, position: FRAMES, value: bus.gain / 2 }], segments: [{ kind: 'hold' }],
		})),
	});
	const archive = createSoundscaperScapeNativeRuntime();
	const saved = await archive.exportScapeProject(original, sender);
	assert.ok(saved.blob);
	const opened: unknown = (await archive.importScapeProject(saved.blob, recipient, { recover: false })).project;
	assert.ok(validateSoundscaperProject(opened));
	const stored = await readCustodyPcm(recipient, voice);
	assertPcmChannelsEqual(stored, pcm, 'reopened dialogue PCM');
	const clock = new MockAudioContext();
	const engine = createAudioEditorEngine({ audioContextFactory: () => clock as unknown as EngineAudioContext });
	const engineRuntime = engine as unknown as EngineRuntimeHost;
	const buffer = new MockAudioBuffer(2, FRAMES, SAMPLE_RATE);
	for (const [channel, samples] of stored.entries()) buffer.getChannelData(channel).set(samples);
	engine.loadProject(opened as unknown as EngineProject, new Map([[voice.id, buffer as unknown as AudioBuffer]]));
	let current = opened;
	let commits = 0;
	const binding = createSoundscaperAutomationControllerBinding({
		get project() { return current; }, engine,
		actions: { edit: { commit(command) {
			commits++;
			current = applySoundscaperProjectCommand(current, command as AudioEditorCommand);
			return current;
		} } }, getSnapshot: () => ({}), subscribe: () => () => undefined,
	});
	try {
		await engine.play();
		const gain = engineRuntime.graph?.projectGainParams.groups?.get(group.id)?.param;
		assert.ok(gain);
		const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, Symbol.iterator);
		assert.ok(descriptor);
		const nativeIterator = Array.prototype[Symbol.iterator];
		let auxiliaryRows = 0;
		Object.defineProperty(Array.prototype, Symbol.iterator, { ...descriptor, value(this: readonly unknown[]) {
			if ((this === opened.mixer.sends || this === opened.mixer.cues) && new Error().stack?.includes('at stripRecord')) {
				auxiliaryRows += this.length;
			}
			return nativeIterator.call(this);
		} });
		try { binding.actions.setMode('touch', 'programme-gain'); }
		finally { Object.defineProperty(Array.prototype, Symbol.iterator, descriptor); }
		assert.equal(gain.value, group.gain / 2);
		const token = binding.actions.beginGesture('programme-gain');
		assert.equal(gain.value, group.gain);
		observe(96);
		binding.actions.previewGesture(token, 0.25);
		assert.equal(gain.value, 0.25);
		observe(144);
		binding.actions.releaseGesture(token, 0.125);
		assert.equal(commits, 1);
		assert.equal(current.automationLanes[0]?.points.find(point => point.position === 144)?.value, 0.125);
		assert.deepEqual(current.automationLanes.slice(1), opened.automationLanes.slice(1));
		assert.equal(resolveSoundscaperAutomationTarget(current, 'send-63-gain')?.controlValue, 0.5);
		assert.equal(resolveSoundscaperAutomationTarget(current, 'cue-63-gain')?.controlValue, 0.125);
		assert.deepEqual(current.mixer, opened.mixer);
		await recipient.saveProject(current);
		const persisted: unknown = await recipient.loadProject(current.id);
		assert.ok(validateSoundscaperProject(persisted));
		assert.deepEqual(persisted.automationLanes, current.automationLanes);
		assert.equal(auxiliaryRows, 0, 'resolving a group should not copy any auxiliary bus rows');
	} finally {
		binding.dispose();
		await engine.dispose();
	}

	function observe(frame: number): void {
		clock.currentTime = engineRuntime.playbackStartTime + (frame + 0.25) / SAMPLE_RATE;
		assert.equal(engine.getPositionFrames(), frame);
		engineRuntime[ENGINE_EMIT_POSITION]();
	}
});

function mixerStrip(id: string, gain: number): MixerStripV21 {
	return { id, name: id, gain, channelCount: 2, color: '', pan: 0, mute: false, solo: false, collapsed: false,
		effectsActive: true, effects: [] };
}

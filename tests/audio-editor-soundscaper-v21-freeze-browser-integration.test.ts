/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { AudioTrackFreezeCoordinatorCommandV21 } from '../src/common/editor/audio-track-freeze-coordinator-v21.ts';
import { publishProjectView } from '../src/common/editor/controller/document/document-snapshot.ts';
import type { EngineRenderMixOptions } from '../src/common/editor/engine/public-api.ts';
import {
	createAudioClip, createAudioSource,
	createAudioTrack,
} from '../src/common/editor/project-media-factory.ts';
import {
	createSoundscaperAudioFreezeActions,
	type SoundscaperAudioFreezeRenderEngine,
} from '../src/soundscaper/editor-audio-track-freeze-actions.ts';
import {
	createSoundscaperAudioTrackFreezePlaybackService,
} from '../src/soundscaper/editor-audio-track-freeze-playback.ts';
import { createSoundscaperPlaybackProjectService } from '../src/soundscaper/editor-project-playback.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject, type SoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { canStageTracktionEdit } from '../src/soundscaper/tracktion-editor-render.ts';
import { buildLegacyTracktionEdit } from '../src/soundscaper/tracktion-legacy-edit.ts';

import { deferred, MemoryFreezeStore } from './helpers/freeze-memory-store.ts';

const NOW = '2026-08-14T12:00:00.000Z';

test('browser freeze actions accept detached controller snapshots through render, refresh, unfreeze, and commit', async () => {
	const { store, playback, liveSourceSha256 } = await prepareVoiceFreeze();
	let current = projectFixture(liveSourceSha256);
	const renderCalls: Array<Readonly<{ project: Record<string, unknown>; options: EngineRenderMixOptions }>> = [];
	const controller = {
		get project() { return publishProjectView(current); },
		actions: {
			edit: {
				commit(command: AudioTrackFreezeCoordinatorCommandV21) {
					current = applySoundscaperProjectCommand(current, command, { now: NOW });
					return current;
				},
			},
		},
	};
	let sourceSequence = 0;
	let clipSequence = 0;
	const binding = createSoundscaperAudioFreezeActions(
		{ store, playback },
		controller,
		{
			createId: (kind) => kind === 'source'
				? `voice-freeze-${String(++sourceSequence)}`
				: `voice-freeze-clip-${String(++clipSequence)}`,
			createRenderEngine: () => fakeRenderEngine(renderCalls),
		},
	);

	assert.equal(binding.actions.getStatus('voice'), 'none');
	const initialFreeze = binding.actions.freeze('voice');
	assert.equal(binding.actions.getStatus('voice'), 'verifying');
	await initialFreeze;
	assert.equal(binding.actions.getStatus('voice'), 'fresh');
	assert.equal(sourceSequence, 1);
	assert.equal(renderCalls.length, 1);
	const renderTrack = (renderCalls[0]!.project.tracks as Record<string, unknown>[])[0]!;
	assert.deepEqual(
		{ gain: renderTrack.gain, pan: renderTrack.pan, mute: renderTrack.mute, solo: renderTrack.solo },
		{ gain: 1, pan: 0, mute: false, solo: false },
	);
	// Pre-master capture retains the track width and its existing channel maps.
	assert.equal(current.masterChannels, 2);
	assert.equal(renderCalls[0]!.project.masterChannels, 1);
	assert.deepEqual(renderCalls[0]!.options, {
		startFrame: 12, endFrame: 20, includeTail: 0, includeMaster: false,
		includeTrackPan: false, respectMuteSolo: false, outputFrames: 8,
		preRollFrames: 0, signal: renderCalls[0]!.options.signal,
	});
	const firstFreeze = freezeTrack(current);
	assert.equal(firstFreeze.audioFreeze?.derivedSourceId, 'voice-freeze-1');
	assert.deepEqual(firstFreeze.clipIds, ['voice-clip']);
	const derived = current.sources.find(({ id }) => id === 'voice-freeze-1') as Record<string, unknown>;
	assert.match(String(derived.contentSha256), /^[a-f0-9]{64}$/u);
	assert.equal(Object.hasOwn(derived, 'pcm'), false);
	assert.equal(store.has('voice-freeze-1'), true);
	const playbackProjection = playback.projectForPlayback(current);
	assert.deepEqual(playbackProjection.requiredAudioSourceIds, ['voice-freeze-1']);
	assert.equal(projectedTrack(playbackProjection.project).effectsActive, false);
	assert.equal(projectedClip(playbackProjection.project).sourceId, 'voice-freeze-1');
	assert.equal(canStageTracktionEdit(playbackProjection.project), true);
	assert.equal(buildLegacyTracktionEdit(playbackProjection.project, { timelineOnly: true }).omitMedia('voice-source'), true);
	const reopenedPlayback = createSoundscaperAudioTrackFreezePlaybackService(
		createSoundscaperPlaybackProjectService(),
		store,
	);
	const reopened = structuredClone(current);
	await reopenedPlayback.prepareProjectForActivation?.(reopened);
	const reopenedProjection = reopenedPlayback.projectForPlayback(reopened);
	assert.equal(reopenedPlayback.getFreezeStatus(reopened, 'voice'), 'fresh');
	assert.deepEqual(reopenedProjection.requiredAudioSourceIds, ['voice-freeze-1']);
	assert.equal(projectedClip(reopenedProjection.project).sourceId, 'voice-freeze-1');
	const reopenedStale = applySoundscaperProjectCommand(reopened, {
		type: 'effect/add', scope: 'track', trackId: 'voice',
		effect: { id: 'stale-highpass', type: 'highpass', enabled: true, params: {} },
	});
	await reopenedPlayback.prepareProjectForActivation?.(reopenedStale);
	assert.equal(reopenedPlayback.getFreezeStatus(reopenedStale, 'voice'), 'stale');
	assert.equal(projectedClip(reopenedPlayback.projectForPlayback(reopenedStale).project).sourceId, 'voice-source');
	reopenedPlayback.dispose();
	const missingFreezeAuthority = await store.getSourceMetadata('voice-freeze-1');
	assert.ok(missingFreezeAuthority);
	assert.equal(await store.discardSourceIfCurrent(missingFreezeAuthority), true);
	const degradedPlayback = createSoundscaperAudioTrackFreezePlaybackService(
		createSoundscaperPlaybackProjectService(), store,
	);
	await degradedPlayback.prepareProjectForActivation?.(current);
	assert.equal(degradedPlayback.getFreezeStatus(current, 'voice'), 'unknown');
	const degradedProjection = degradedPlayback.projectForPlayback(current).project;
	assert.equal(projectedClip(degradedProjection).sourceId, 'voice-source');
	assert.equal(canStageTracktionEdit(degradedProjection), true);
	assert.equal(buildLegacyTracktionEdit(degradedProjection, { timelineOnly: true }).omitMedia('voice-freeze-1'), true);
	degradedPlayback.dispose();
	store.seed('voice-freeze-1', [Float32Array.from({ length: 8 }, (_, index) => (index + 1) / 8)]);
	current = applySoundscaperProjectCommand(current, {
		type: 'effect/add', scope: 'track', trackId: 'voice',
		effect: { id: 'live-stale-highpass', type: 'highpass', enabled: true, params: {} },
	});
	assert.equal(binding.actions.getStatus('voice'), 'stale');
	assert.equal(projectedClip(playback.projectForPlayback(current).project).sourceId, 'voice-source');

	await binding.actions.refresh('voice');
	assert.equal(binding.actions.getStatus('voice'), 'fresh');
	assert.equal(freezeTrack(current).audioFreeze?.derivedSourceId, 'voice-freeze-2');
	assert.equal(current.sources.some(({ id }) => id === 'voice-freeze-1'), false);
	assert.equal(store.has('voice-freeze-1'), true, 'refresh leaves history-owned bytes for retention');
	assert.deepEqual(playback.projectForPlayback(current).requiredAudioSourceIds, ['voice-freeze-2']);

	await binding.actions.unfreeze('voice');
	assert.equal(binding.actions.getStatus('voice'), 'none');
	assert.equal(Object.hasOwn(freezeTrack(current), 'audioFreeze'), false);
	assert.deepEqual(freezeTrack(current).clipIds, ['voice-clip']);
	assert.deepEqual(playback.projectForPlayback(current).requiredAudioSourceIds, []);
	assert.equal(store.has('voice-freeze-2'), true, 'unfreeze leaves history-owned bytes for retention');

	await binding.actions.freeze('voice');
	await binding.actions.commit('voice');
	const committedTrack = freezeTrack(current);
	assert.equal(Object.hasOwn(committedTrack, 'audioFreeze'), false);
	assert.deepEqual(committedTrack.effects, []);
	assert.deepEqual(committedTrack.clipIds, ['voice-freeze-clip-1']);
	const committed = current.clips.find(({ id }) => id === 'voice-freeze-clip-1') as Record<string, unknown>;
	assert.deepEqual({
		sourceId: committed.sourceId,
		timelineStartFrame: committed.timelineStartFrame,
		durationFrames: committed.durationFrames,
		gain: committed.gain,
	}, { sourceId: 'voice-freeze-3', timelineStartFrame: 12, durationFrames: 3_393, gain: 1 });
	assert.equal(renderCalls[2]!.options.outputFrames, 3_393);
	assert.equal(renderCalls[2]!.options.includeTail, 3_385 / 48_000);
	const committedPcm = await store.readSourceChunk('voice-freeze-3', 0);
	assert.equal(committedPcm.frames, 3_393);
	assert.ok(Math.abs(committedPcm.channels[0]![8]!) > .01, 'the filter release is audible');
	assert.ok(Math.abs(committedPcm.channels[0]!.at(-1)!) < .0001, 'the captured release settles');
	assert.deepEqual(playback.projectForPlayback(current).requiredAudioSourceIds, []);
	assert.doesNotMatch(JSON.stringify(current), /"(?:pcm|channelData|audioBuffer|chunks|bytes|blob|data)"/u);

	await binding.dispose();
	playback.dispose();
});

test('an unrelated edit during a freeze does not discard the render', async () => {
	// A selection edit changes document identity without changing frozen material.
	const { store, playback, liveSourceSha256 } = await prepareVoiceFreeze();
	let current = projectFixture(liveSourceSha256);
	const controller = {
		get project() { return current; },
		actions: {
			edit: {
				commit(command: AudioTrackFreezeCoordinatorCommandV21) {
					current = applySoundscaperProjectCommand(current, command, { now: NOW });
					return current;
				},
			},
		},
	};
	const renderCalls: Array<Readonly<{ project: Record<string, unknown>; options: EngineRenderMixOptions }>> = [];
	const binding = createSoundscaperAudioFreezeActions(
		{ store, playback },
		controller,
		{
			createId: (kind) => kind === 'source' ? 'voice-freeze-1' : 'voice-freeze-clip-1',
			createRenderEngine: () => fakeRenderEngine(renderCalls, () => {
				current = applySoundscaperProjectCommand(current, {
					type: 'selection/set', startFrame: 0, endFrame: 4, trackIds: ['voice'],
				} as never, { now: NOW });
			}),
		},
	);

	await binding.actions.freeze('voice');
	assert.equal(binding.actions.getStatus('voice'), 'fresh');
	assert.equal(freezeTrack(current).audioFreeze?.derivedSourceId, 'voice-freeze-1');
	await binding.dispose();
	playback.dispose();
});

test('an edit to the frozen material during a freeze still discards the render', async () => {
	const { store, playback, liveSourceSha256 } = await prepareVoiceFreeze();
	let current = projectFixture(liveSourceSha256);
	const controller = {
		get project() { return current; },
		actions: {
			edit: {
				commit(command: AudioTrackFreezeCoordinatorCommandV21) {
					current = applySoundscaperProjectCommand(current, command, { now: NOW });
					return current;
				},
			},
		},
	};
	const renderCalls: Array<Readonly<{ project: Record<string, unknown>; options: EngineRenderMixOptions }>> = [];
	const binding = createSoundscaperAudioFreezeActions(
		{ store, playback },
		controller,
		{
			createId: (kind) => kind === 'source' ? 'voice-freeze-1' : 'voice-freeze-clip-1',
			createRenderEngine: () => fakeRenderEngine(renderCalls, () => {
				current = applySoundscaperProjectCommand(current, {
					type: 'effect/add', scope: 'track', trackId: 'voice',
					effect: { id: 'mid-render-highpass', type: 'highpass', enabled: true, params: {} },
				} as never, { now: NOW });
			}),
		},
	);

	await assert.rejects(() => binding.actions.freeze('voice'), /freeze project changed/iu);
	assert.equal(Object.hasOwn(freezeTrack(current), 'audioFreeze'), false);
	await binding.dispose();
	playback.dispose();
});

test('disposing freeze actions reports a failed cancellation rollback', async () => {
	const { store, playback, liveSourceSha256 } = await prepareVoiceFreeze();
	let current = projectFixture(liveSourceSha256);
	const controller = {
		get project() { return current; },
		actions: { edit: { commit(command: AudioTrackFreezeCoordinatorCommandV21) {
			current = applySoundscaperProjectCommand(current, command, { now: NOW });
			return current;
		} } },
	};
	const verificationStarted = deferred();
	const continueVerification = deferred();
	const rollbackFailure = new Error('planned freeze rollback failure');
	const binding = createSoundscaperAudioFreezeActions({
		store,
		playback: {
			...playback,
			async hashSourceContent(projectId, source, signal) {
				const result = await playback.hashSourceContent(projectId, source, signal);
				if (source.id === 'voice-freeze-cancelled') {
					verificationStarted.resolve();
					await continueVerification.promise;
				}
				return result;
			},
		},
	}, controller, {
		createId: (kind) => kind === 'source' ? 'voice-freeze-cancelled' : 'unused-clip',
		createRenderEngine: () => fakeRenderEngine([]),
	});
	const freezing = binding.actions.freeze('voice');
	const freezeFailure = assert.rejects(freezing, (error) => (
		error instanceof AggregateError && error.errors.includes(rollbackFailure)
	));
	await verificationStarted.promise;
	store.failNextDiscard(rollbackFailure);
	const disposal = assert.rejects(binding.dispose(), (error) => (
		error instanceof AggregateError && error.errors.includes(rollbackFailure)
	));
	continueVerification.resolve();
	await Promise.all([freezeFailure, disposal]);
	assert.equal(store.has('voice-freeze-cancelled'), true, 'the reported rollback failure left its exact body');
	playback.dispose();
});

test('disposing during source metadata lookup stops before offline graph load', async () => {
	const { store, playback, liveSourceSha256 } = await prepareVoiceFreeze();
	let current = projectFixture(liveSourceSha256);
	const controller = {
		get project() { return current; },
		actions: { edit: { commit(command: AudioTrackFreezeCoordinatorCommandV21) {
			current = applySoundscaperProjectCommand(current, command, { now: NOW });
			return current;
		} } },
	};
	const engineCreated = deferred();
	let metadataGate: Readonly<{ started: Promise<void>; resolve(): void }> | null = null;
	let graphLoads = 0;
	let renderCalls = 0;
	const binding = createSoundscaperAudioFreezeActions({ store, playback }, controller, {
		createId: (kind) => kind === 'source' ? 'voice-freeze-cancelled-metadata' : 'unused-clip',
		createRenderEngine: () => {
			metadataGate = store.deferNextMetadata();
			engineCreated.resolve();
			return {
				loadProject() { graphLoads += 1; },
				async renderTrack() { renderCalls += 1; return { channels: [new Float32Array(8)] }; },
				async dispose() { /* no-op */ },
			};
		},
	});
	const freezing = binding.actions.freeze('voice');
	const freezeFailure = assert.rejects(freezing, /disposed|abort/iu);
	await engineCreated.promise;
	const gate = metadataGate as Readonly<{ started: Promise<void>; resolve(): void }> | null;
	assert.ok(gate);
	await gate.started;
	const disposal = binding.dispose();
	gate.resolve();
	await Promise.all([freezeFailure, disposal]);
	assert.equal(graphLoads, 0, 'an aborted render never loads its project graph');
	assert.equal(renderCalls, 0);
	playback.dispose();
});

async function prepareVoiceFreeze() {
	const store = new MemoryFreezeStore();
	store.seed('pcm:voice', [Float32Array.from({ length: 8 }, (_, index) => index / 8)]);
	const playback = createSoundscaperAudioTrackFreezePlaybackService(createSoundscaperPlaybackProjectService(), store);
	const liveSourceSha256 = await playback.hashSourceContent('freeze-browser-project', createAudioSource({
		id: 'voice-source', storageKey: 'pcm:voice', frameCount: 8, channelCount: 1,
		sampleRate: 48_000, originalSampleRate: 48_000, sampleFormat: 'float32', chunkFrames: 65_536,
	}));
	return { store, playback, liveSourceSha256 };
}

function projectFixture(contentSha256: string): SoundscaperProject {
	const source = createAudioSource({
		id: 'voice-source', storageKey: 'pcm:voice', contentSha256,
		frameCount: 8, channelCount: 1, sampleRate: 48_000, originalSampleRate: 48_000,
		sampleFormat: 'float32', chunkFrames: 65_536,
	});
	const clip = createAudioClip({
		id: 'voice-clip', sourceId: source.id, title: 'Voice', timelineStartFrame: 12,
		durationFrames: 8, sourceStartFrame: 0, sourceDurationFrames: 8,
	});
	const track = createAudioTrack({
		id: 'voice', name: 'Voice', gain: 0.25, pan: 0.5, mute: true,
		clipIds: [clip.id], effects: [],
	});
	return createSoundscaperProject({
		id: 'freeze-browser-project', title: 'Freeze browser integration', now: NOW,
		sources: [source], clips: [clip], tracks: [track],
		sequences: [{ id: 'main-sequence', trackIds: [track.id] }],
		primarySequenceId: 'main-sequence',
	});
}

function fakeRenderEngine(
	calls: Array<Readonly<{ project: Record<string, unknown>; options: EngineRenderMixOptions }>>,
	onRender?: () => void,
): SoundscaperAudioFreezeRenderEngine {
	let project: Record<string, unknown> | null = null;
	return {
		loadProject(value: unknown) {
			project = value as Record<string, unknown>;
		},
		async renderTrack(_trackId: unknown, options: EngineRenderMixOptions = {}) {
			assert.ok(project);
			calls.push({ project, options });
			onRender?.();
			const frames = Number(options.outputFrames);
			const output = Float32Array.from({ length: frames }, (_, index) => index < 8 ? (index + 1) / 8 : 0);
			if (Number(options.includeTail) > 0) {
				// The fixture's added default high-pass retains its charged history.
				const angle = 2 * Math.PI * 80 / 48_000, cosine = Math.cos(angle);
				const alpha = Math.sin(angle) / (2 * .707), a0 = 1 + alpha;
				const b0 = (1 + cosine) / (2 * a0), b1 = -(1 + cosine) / a0;
				const a1 = -2 * cosine / a0, a2 = (1 - alpha) / a0;
				let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
				for (let frame = 0; frame < frames; frame++) {
					const sample = output[frame]!;
					const filtered = b0 * sample + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
					x2 = x1; x1 = sample; y2 = y1; y1 = filtered;
					output[frame] = filtered;
				}
			}
			return { channels: [output] };
		},
		async dispose() { /* no-op */ },
	};
}

function freezeTrack(project: SoundscaperProject): Record<string, unknown> & {
	readonly audioFreeze?: Readonly<{ readonly derivedSourceId: string }>;
} {
	return project.tracks.find(({ id }) => id === 'voice') as never;
}

function projectedTrack(project: object): Record<string, unknown> {
	return (project as { tracks: Record<string, unknown>[] }).tracks.find(({ id }) => id === 'voice')!;
}

function projectedClip(project: object): Record<string, unknown> {
	const target = projectedTrack(project);
	return (project as { clips: Record<string, unknown>[] }).clips
		.find(({ id }) => id === (target.clipIds as string[])[0])!;
}

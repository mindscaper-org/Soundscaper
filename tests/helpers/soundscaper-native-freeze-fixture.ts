/* SPDX-License-Identifier: AGPL-3.0-only */

import type { TestContext } from 'node:test';
import { computeAudioTrackFreezeDigestsV1, type AudioTrackFreezeV1 } from '../../src/common/editor/audio-track-freeze-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../../src/common/editor/project-media-factory.ts';
import { createSoundscaperAudioTrackFreezePlaybackService } from '../../src/soundscaper/editor-audio-track-freeze-playback.ts';
import { applySoundscaperProjectCommand } from '../../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperPlaybackProjectService } from '../../src/soundscaper/editor-project-playback.ts';
import { createSoundscaperEphemeralProjectStore } from '../../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject } from '../../src/soundscaper/editor-project.ts';

const LIVE_DIGEST = 'ab'.repeat(32);
const DERIVED_DIGEST = 'cd'.repeat(32);
export const NOW = '2026-09-05T09:00:00.000Z';

export function legacyNativeFreeze(project: ReturnType<typeof createSoundscaperProject>) {
	return {
		...project,
		tracks: project.tracks.map(track => track.id === 'voice' ? { ...track, opaqueExtensions: {} } : track),
	};
}

export function installFreeze(project: ReturnType<typeof createSoundscaperProject>) {
	const { freeze, derivedSource, sourceContentIdentities } = fixture();
	return applySoundscaperProjectCommand(project, {
		type: 'audio-freeze/install',
		trackId: 'voice', expectedFreeze: null, replacementFreeze: freeze, derivedSource,
		sourceContentIdentities,
	} as never, { now: NOW });
}

export function binding(trackId = 'track-1', bypassed = false) {
	return {
		type: 'native-plugin/bind', operation: 'author', trackId,
		effect: {
			id: 'native-effect-1', type: 'native-plugin', enabled: true, bypassed,
			params: { instanceId: 'native-instance-1', latencyFrames: 128 },
			context: {
				format: 'clap', stablePluginId: 'org.example.effect', binarySha256: 'b'.repeat(64),
			},
		},
		state: state(bypassed),
	} as const;
}

export function state(bypassed = false) {
	const sha256 = 'c'.repeat(64);
	return {
		instanceId: 'native-instance-1', format: 'clap', stablePluginId: 'org.example.effect',
		binarySha256: 'b'.repeat(64),
		stateBody: {
			kind: 'native-plugin-state' as const,
			bodyId: `native-plugin-state:${sha256}`,
			byteLength: 1,
			sha256,
		},
		enabled: true, bypassed, continuity: bypassed ? 'bypass' as const : 'live' as const, latencySamples: 128,
	};
}

export function changedState(bypassed = false) {
	const original = state(bypassed);
	const sha256 = 'd'.repeat(64);
	return {
		type: 'native-plugin-state/upsert',
		state: { ...original, stateBody: { ...original.stateBody, bodyId: `native-plugin-state:${sha256}`, sha256 } },
	} as const;
}

export async function nativeFreezeFixture(context: TestContext, bypassed = false) {
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
	const makePlayback = () => createSoundscaperAudioTrackFreezePlaybackService(createSoundscaperPlaybackProjectService(), store);
	const playback = makePlayback();
	const seeds = fixture();
	const writeAndHash = async (source: typeof seeds.derivedSource, value: number) => {
		const writer = await store.beginSourceWrite(source.storageKey, source);
		await writer.write([
			new Float32Array(source.frameCount).fill(value), new Float32Array(source.frameCount).fill(-value),
		]);
		await writer.commit();
		return playback.hashSourceContent(seeds.project.id, { ...source, contentSha256: undefined });
	};
	const persisted = fixture(await writeAndHash(seeds.liveSource, 0.125), await writeAndHash(seeds.derivedSource, 0.5));
	const bound = applySoundscaperProjectCommand(persisted.project, binding('voice', bypassed), { now: NOW });
	const { freeze: range, derivedSource, sourceContentIdentities } = persisted;
	const digests = computeAudioTrackFreezeDigestsV1({
		sampleRate: bound.sampleRate, renderStartFrame: range.renderStartFrame, renderFrameCount: range.renderFrameCount,
		track: bound.tracks[0], clips: bound.clips, sourceContentIdentities,
		automationLanes: bound.automationLanes, tempoMap: bound.tempoMap ?? null,
	});
	const freeze = { ...range, ...digests };
	const frozen = applySoundscaperProjectCommand(bound, {
		type: 'audio-freeze/install', trackId: 'voice', expectedFreeze: null,
		replacementFreeze: freeze, derivedSource, sourceContentIdentities,
	}, { now: NOW });
	await playback.prepareProjectForActivation?.(frozen);
	return {
		frozen, freeze, digests, derivedSource, playback,
		async reopen(value: typeof frozen) {
			const project = JSON.parse(JSON.stringify(value)) as typeof frozen;
			const reopened = makePlayback();
			await reopened.prepareProjectForActivation?.(project);
			return { project, playback: reopened };
		},
	};
}

export function fixture(liveDigest = LIVE_DIGEST, derivedDigest = DERIVED_DIGEST) {
	const liveSource = createAudioSource({
		id: 'voice-live', storageKey: 'pcm:voice-live', frameCount: 512,
		channelCount: 2, sampleRate: 48_000, originalSampleRate: 48_000,
		sampleFormat: 'float32', chunkFrames: 65_536, contentSha256: liveDigest,
	});
	const liveClip = createAudioClip({
		id: 'voice-clip', sourceId: 'voice-live', title: 'Voice', timelineStartFrame: 0,
		durationFrames: 512, sourceStartFrame: 0, sourceDurationFrames: 512,
	});
	const voiceTrack = createAudioTrack({
		id: 'voice', name: 'Voice', gain: 0.8, pan: -0.2, clipIds: ['voice-clip'],
	});
	const hostTrack = createAudioTrack({ id: 'track-1', name: 'Track', clipIds: [] });
	const project = createSoundscaperProject({
		id: 'freeze-native-project', title: 'Freeze and native project', now: NOW,
		sources: [liveSource], clips: [liveClip], tracks: [voiceTrack, hostTrack],
		sequences: [{ id: 'main-sequence', trackIds: ['voice', 'track-1'] }],
		primarySequenceId: 'main-sequence',
	} as never);
	const sourceContentIdentities = Object.freeze([
		Object.freeze({ sourceId: 'voice-live', contentSha256: liveDigest }),
	]);
	const digests = computeAudioTrackFreezeDigestsV1({
		sampleRate: project.sampleRate,
		renderStartFrame: 0,
		renderFrameCount: 1_024,
		track: project.tracks[0],
		clips: project.clips,
		sourceContentIdentities,
		automationLanes: project.automationLanes,
		tempoMap: project.tempoMap ?? null,
	});
	const freeze: AudioTrackFreezeV1 = {
		schemaVersion: 1, derivedSourceId: 'voice-freeze', ...digests,
		renderStartFrame: 0, renderFrameCount: 1_024,
		capturePosition: 'post-insert-pre-strip',
	};
	const derivedSource = createAudioSource({
		id: 'voice-freeze', storageKey: 'derived:voice-freeze', contentSha256: derivedDigest,
		frameCount: 1_024, channelCount: 2, sampleRate: 48_000, originalSampleRate: 48_000,
		sampleFormat: 'float32', chunkFrames: 65_536,
	});
	return { project, freeze, liveSource, derivedSource, sourceContentIdentities };
}

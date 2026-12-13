/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import {
	computeAudioTrackFreezeDigestsV1,
	type AudioTrackFreezeV1,
} from '../src/common/editor/audio-track-freeze-v21.ts';
import { compileClipEffectLatencyPlan } from '../src/common/editor/engine/clip-effect-latency-plan.ts';
import type {
	ProjectFeatureRequirementsManifest,
} from '../src/common/editor/project-feature-requirements.ts';
import { composeProjectFeaturePlaybackProjection } from
	'../src/common/editor/project-feature-playback-projection.ts';
import {
	createAudioClip,
	createAudioSource,
	createAudioTrack,
} from '../src/common/editor/project-media-factory.ts';
import {
	reconcileSoundscaperProjectFeatureRequirements,
	validateSoundscaperProjectFeatureRequirements,
	SOUNDSCAPER_AUDIO_TRACK_FREEZE_REQUIREMENT_ID_PREFIX,
} from '../src/soundscaper/editor-project-feature-requirements.ts';
import {
	projectNativePluginPlayback,
	SOUNDSCAPER_NATIVE_PLUGIN_REQUIREMENT_PREFIX,
} from '../src/soundscaper/editor-native-plugin-playback.ts';
import { createSoundscaperProjectFeatureCompatibilityService } from
	'../src/soundscaper/editor-project-feature-compatibility.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import {
	assertCurrentSoundscaperFreezeProject,
	captureSoundscaperFreezeProject,
} from '../src/soundscaper/editor-audio-track-freeze-currency.ts';
import { createSoundscaperAudioTrackFreezePlaybackService } from '../src/soundscaper/editor-audio-track-freeze-playback.ts';
import {
	createSoundscaperProjectHistory,
	executeSoundscaperProjectCommand,
	redoSoundscaperProjectCommand,
	undoSoundscaperProjectCommand,
} from '../src/soundscaper/editor-project-history.ts';
import { createSoundscaperPlaybackProjectService } from '../src/soundscaper/editor-project-playback.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { validateSoundscaperProject } from '../src/soundscaper/editor-project-validation.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import {
	inheritTrackFolderMediaStateProjectionV12,
	projectTrackFolderMediaStateV12,
} from '../src/common/editor/track-folder-media-runtime.ts';

const LIVE_DIGEST = 'ab'.repeat(32);
const DERIVED_DIGEST = 'cd'.repeat(32);
const NOW = '2026-09-05T09:00:00.000Z';

test('a frozen track and a hosted native plug-in reconcile to a manifest that validates', () => {
	const frozen = installFreeze(fixture().project);
	// Both reconcilers append their own rows, so the canonical manifest is
	// [...common, ...freeze, ...native]; validation has to accept exactly that.
	const hosted = { ...frozen, nativePluginStates: [state()] } as Readonly<Record<string, unknown>>;
	const manifest = reconcileSoundscaperProjectFeatureRequirements(
		hosted,
		hosted.featureRequirements as ProjectFeatureRequirementsManifest,
	);
	const document = { ...hosted, featureRequirements: manifest };

	assert.equal(validateSoundscaperProjectFeatureRequirements(document), true);
	assert.deepEqual(prefixes(manifest), [
		SOUNDSCAPER_AUDIO_TRACK_FREEZE_REQUIREMENT_ID_PREFIX,
		SOUNDSCAPER_NATIVE_PLUGIN_REQUIREMENT_PREFIX,
	]);
});

test('full feature validation derives the hosted native requirements once', () => {
	const frozen = installFreeze(fixture().project);
	const native = Array.from({ length: 16 }, (_, index) => ({ ...state(), instanceId: `validation-native-${String(index)}` }));
	const hosted = { ...frozen, nativePluginStates: native };
	const manifest = reconcileSoundscaperProjectFeatureRequirements(hosted, hosted.featureRequirements);
	let idReads = 0;
	const observed = { ...hosted, featureRequirements: manifest,
		nativePluginStates: native.map(record => new Proxy(record, {
			get(target, key, receiver) {
				if (key === 'instanceId') idReads += 1;
				return Reflect.get(target, key, receiver);
			},
		})),
	};
	assert.deepEqual(reconcileSoundscaperProjectFeatureRequirements(observed, manifest), manifest);
	const readsPerReconciliation = idReads;
	assert.ok(readsPerReconciliation > 0);
	idReads = 0;
	assert.equal(validateSoundscaperProjectFeatureRequirements(observed), true);
	assert.equal(idReads, readsPerReconciliation, 'full validation should derive the same native rows once');

	const requirements = manifest.requirements.map(row => row.id.startsWith(SOUNDSCAPER_NATIVE_PLUGIN_REQUIREMENT_PREFIX)
		? { ...row, displayName: 'Untrusted native label' } : row);
	assert.throws(() => validateSoundscaperProjectFeatureRequirements({
		...observed, featureRequirements: { ...manifest, requirements },
	}), /reserved native plug-in requirement conflicts with baseline project state/u);
});

test('full feature validation reads one manifest context', () => {
	const project = fixture().project;
	let passes = 0;
	const observed = { ...project, clips: new Proxy(project.clips, {
		get(target, key, receiver) {
			if (key === 'map') passes += 1;
			return Reflect.get(target, key, receiver);
		},
	}) };
	assert.equal(validateSoundscaperProjectFeatureRequirements(observed), true);
	assert.equal(passes, 1, 'full feature validation should read the timeline context once');
});

void test('plug-in-free playback uses the registered capability sets directly', () => {
	const project = fixture().project;
	const service = createSoundscaperPlaybackProjectService();
	const expected = service.projectForPlayback(project).featureRequirementsReport;
	let nativeCapabilityScans = 0;
	const observed = { ...project, nativePluginStates: new Proxy(project.nativePluginStates, {
		get(target, property, receiver): unknown {
			if (property === Symbol.iterator) nativeCapabilityScans += 1;
			return Reflect.get(target, property, receiver);
		},
	}) };
	assert.deepEqual(service.projectForPlayback(observed).featureRequirementsReport, expected);
	assert.deepEqual(service.projectForAudioRenderedFallbackDelivery(observed).featureRequirementsReport, expected);
	assert.deepEqual(service.projectForVideoRenderedFallbackDelivery(observed).featureRequirementsReport, expected);
	assert.equal(nativeCapabilityScans, 0);
});

test('validating an unfrozen project skips Freeze-specific source admission', () => {
	const project = createSoundscaperProject({
		id: 'unfrozen-large-source-catalog',
		sources: Array.from({ length: 128 }, (_, index) => createAudioSource({
			id: 'unfrozen-source-' + String(index), frameCount: 48, sampleRate: 48_000, channelCount: 1,
		})),
	});
	const tracked = project.sources.at(-1)!;
	let reads = 0;
	const sources = [...project.sources.slice(0, -1), new Proxy(tracked, {
		get(target, key, receiver) {
			if (key === 'id' && new Error().stack?.includes('at exactRecordIdIndex')) reads += 1;
			return Reflect.get(target, key, receiver);
		},
	})];
	let copies = 0;
	const observedSources = new Proxy(sources, {
		get(target, property, receiver) {
			if (property === 'map' && new Error().stack?.includes('at freezeDocumentContext')) copies++;
			return Reflect.get(target, property, receiver);
		},
	});
	assert.equal(validateSoundscaperProject({ ...project, sources: observedSources }), true);
	assert.deepEqual({ copies, reads }, { copies: 0, reads: 0 });
	assert.throws(() => validateSoundscaperProjectFeatureRequirements({
		...project, sources: [...project.sources, tracked],
	}), /Duplicate project source ID/u);

	const frozen = installFreeze(fixture().project);
	assert.equal(validateSoundscaperProjectFeatureRequirements(frozen), true);
	assert.throws(() => validateSoundscaperProjectFeatureRequirements({
		...frozen, sources: frozen.sources.filter(source => source.id !== 'voice-freeze'),
	}), /missing|exist/u);
});

test('a native plug-in can be bound into a project that already owns a frozen track', () => {
	const frozen = installFreeze(fixture().project);
	const bound = applySoundscaperProjectCommand(frozen, binding(), { now: NOW });

	assert.equal(validateSoundscaperProject(bound), true);
	assert.deepEqual(prefixes(bound.featureRequirements), [
		SOUNDSCAPER_AUDIO_TRACK_FREEZE_REQUIREMENT_ID_PREFIX,
		SOUNDSCAPER_NATIVE_PLUGIN_REQUIREMENT_PREFIX,
	]);
});

test('a track can be frozen in a project that already hosts a native plug-in', () => {
	const bound = applySoundscaperProjectCommand(fixture().project, binding(), { now: NOW });
	const frozen = installFreeze(bound);

	assert.equal(validateSoundscaperProject(frozen), true);
	assert.deepEqual(prefixes(frozen.featureRequirements), [
		SOUNDSCAPER_AUDIO_TRACK_FREEZE_REQUIREMENT_ID_PREFIX,
		SOUNDSCAPER_NATIVE_PLUGIN_REQUIREMENT_PREFIX,
	]);
});

test('only changed state used by the target inserts invalidates an in-flight freeze', () => {
	const bound = applySoundscaperProjectCommand(fixture().project, binding('voice'), { now: NOW });
	const ticket = captureSoundscaperFreezeProject({ project: bound }, bound, 'voice');
	const unrelated = applySoundscaperProjectCommand(bound, {
		type: 'native-plugin-state/upsert', state: { ...state(), instanceId: 'other-instance' },
	}, { now: NOW });
	assert.doesNotThrow(() => assertCurrentSoundscaperFreezeProject({ project: unrelated }, ticket));
	const changed = applySoundscaperProjectCommand(unrelated, changedState(), { now: NOW });
	assert.throws(() => assertCurrentSoundscaperFreezeProject({ project: changed }, ticket), { name: 'AbortError' });
});

test('changed native state uses live PCM and stays stale when reopened', async (context) => {
	const { frozen, playback, reopen } = await nativeFreezeFixture(context);
	assert.equal(playback.getFreezeStatus(frozen, 'voice'), 'fresh');
	assert.deepEqual(playback.projectForPlayback(frozen).requiredAudioSourceIds, ['voice-freeze']);
	const changed = applySoundscaperProjectCommand(frozen, changedState(), { now: NOW });
	assert.equal(playback.getFreezeStatus(changed, 'voice'), 'stale');
	assert.equal(playback.projectForPlayback(changed).project.clips[0]?.sourceId, 'voice-live');

	const reopened = await reopen(changed);
	assert.equal(reopened.playback.getFreezeStatus(reopened.project, 'voice'), 'stale');
	assert.equal(reopened.playback.projectForPlayback(reopened.project).project.clips[0]?.sourceId, 'voice-live');
});

test('committing a freeze rejects stale native state without rejecting an unchanged V1 commit', async (context) => {
	const { frozen, freeze, digests, derivedSource } = await nativeFreezeFixture(context);
	const command = {
		type: 'audio-freeze/commit', trackId: 'voice', expectedFreeze: freeze,
		operationDigests: digests, derivedSourceContentSha256: derivedSource.contentSha256,
		derivedClip: createAudioClip({ id: 'voice-committed', sourceId: 'voice-freeze', durationFrames: 1_024 }),
	} as const;
	assert.doesNotThrow(() => applySoundscaperProjectCommand(frozen, command));
	const changed = applySoundscaperProjectCommand(frozen, changedState(), { now: NOW });
	assert.throws(() => applySoundscaperProjectCommand(changed, command), /native plug-in state/i);
});

test('legacy V1 freeze reopens and undo and redo restore the appropriate PCM', async (context) => {
	const { frozen, reopen } = await nativeFreezeFixture(context);
	const { project, playback } = await reopen(legacyNativeFreeze(frozen));
	assert.equal(playback.getFreezeStatus(project, 'voice'), 'fresh');
	const history = createSoundscaperProjectHistory(project);
	const sameState = executeSoundscaperProjectCommand(history, {
		type: 'native-plugin-state/upsert', state: state(),
	}, { now: NOW });
	assert.equal(sameState, history);
	const changed = executeSoundscaperProjectCommand(history, changedState(), { now: NOW });
	const reopened = await reopen(changed.present);
	assert.equal(reopened.playback.getFreezeStatus(reopened.project, 'voice'), 'stale');
	const undone = undoSoundscaperProjectCommand(changed);
	assert.equal(playback.getFreezeStatus(undone.present, 'voice'), 'fresh');
	assert.equal(playback.getFreezeStatus(redoSoundscaperProjectCommand(undone).present, 'voice'), 'stale');
});

test('legacy V1 freeze stays stale after saving new state in a temporarily bypassed insert', async (context) => {
	const { frozen, reopen } = await nativeFreezeFixture(context);
	const { project, playback } = await reopen(legacyNativeFreeze(frozen));
	const bypassed = toggleVoiceNativeInsert(project, true);
	assert.equal(playback.getFreezeStatus(bypassed, 'voice'), 'stale');
	assert.equal(playback.getFreezeStatus(toggleVoiceNativeInsert(bypassed, false), 'voice'), 'fresh');

	const changed = applySoundscaperProjectCommand(bypassed, changedState(true), { now: NOW });
	const restored = toggleVoiceNativeInsert(changed, false);
	const reopened = await reopen(restored);
	assert.equal(reopened.playback.getFreezeStatus(reopened.project, 'voice'), 'stale');
	assert.equal(reopened.playback.projectForPlayback(reopened.project).project.clips[0]?.sourceId, 'voice-live');
});

test('editing state for an insert bypassed in the legacy render leaves the freeze fresh', async (context) => {
	const { frozen, reopen } = await nativeFreezeFixture(context, true);
	const { project, playback } = await reopen(legacyNativeFreeze(frozen));
	assert.equal(playback.getFreezeStatus(project, 'voice'), 'fresh');
	const changed = applySoundscaperProjectCommand(project, changedState(true), { now: NOW });
	assert.equal(playback.getFreezeStatus(changed, 'voice'), 'fresh');
	const roundTrip = toggleVoiceNativeInsert(toggleVoiceNativeInsert(changed, false), true);
	assert.equal(playback.getFreezeStatus(roundTrip, 'voice'), 'fresh');
});

function legacyNativeFreeze(project: ReturnType<typeof createSoundscaperProject>) {
	return {
		...project,
		tracks: project.tracks.map(track => track.id === 'voice' ? { ...track, opaqueExtensions: {} } : track),
	};
}

function toggleVoiceNativeInsert(project: ReturnType<typeof createSoundscaperProject>, bypassed: boolean) {
	return applySoundscaperProjectCommand(project, {
		type: 'effect/update', scope: 'track', trackId: 'voice', effectId: 'native-effect-1', changes: { bypassed },
	}, { now: NOW });
}

test('the Soundscaper route composes its native plug-in hook in the shared projection slot', () => {
	const canonical = applySoundscaperProjectCommand(fixture().project, binding(), { now: NOW });
	const report = createSoundscaperProjectFeatureCompatibilityService().evaluate(canonical);
	assert.ok(report);
	const mediaProject = projectTrackFolderMediaStateV12(canonical);
	const expected = composeProjectFeaturePlaybackProjection(mediaProject, report, {
		productProjection: (project, { audioRenderedFallback }) => projectNativePluginPlayback(
			project,
			report,
			audioRenderedFallback?.role === 'audio-track-render-v1'
				? audioRenderedFallback.targetTrackId : null,
			canonical,
		),
	});
	const projection = createSoundscaperPlaybackProjectService().projectForPlayback(canonical);
	assert.deepEqual(
		projection.project,
		inheritTrackFolderMediaStateProjectionV12(mediaProject, expected.project),
	);
	assert.deepEqual({
		audioRenderedFallback: projection.audioRenderedFallback,
		videoRenderedFallback: projection.videoRenderedFallback,
		audioEffectPlaybackBypass: projection.audioEffectPlaybackBypass,
		videoEffectPlaybackBypass: projection.videoEffectPlaybackBypass,
	}, {
		audioRenderedFallback: expected.audioRenderedFallback,
		videoRenderedFallback: expected.videoRenderedFallback,
		audioEffectPlaybackBypass: expected.audioEffectPlaybackBypass,
		videoEffectPlaybackBypass: expected.videoEffectPlaybackBypass,
	});
	const projected = projection.project as Readonly<Record<string, unknown>>;
	const states = projected.nativePluginStates as readonly Readonly<Record<string, unknown>>[];
	assert.deepEqual(
		states.map(({ bypassed, continuity }) => ({ bypassed, continuity })),
		[{ bypassed: true, continuity: 'bypass' }],
		'the explicit Soundscaper product hook must remain active',
	);
});

void test('unavailable native clip inserts are bypassed for Playback and both delivery projections', () => {
	const base = fixture().project;
	const original = binding();
	const liveClip = base.clips[0]!;
	const nativeInsert = applySoundscaperProjectCommand(base, {
		type: 'effect/add', scope: 'clip', trackId: liveClip.id, effect: original.effect,
	}, { now: NOW });
	const inserted = applySoundscaperProjectCommand(nativeInsert, {
		type: 'effect/add', scope: 'clip', trackId: liveClip.id,
		effect: { id: 'keep-filter', type: 'highpass', enabled: true, params: { frequency: 700, q: 1 } },
	}, { now: NOW });
	const project = applySoundscaperProjectCommand(inserted, {
		type: 'native-plugin-state/upsert', state: original.state,
	}, { now: NOW });
	const saved = structuredClone(project);
	assert.equal(validateSoundscaperProject(project), true);
	const { clips, tracks, sampleRate } = project;
	assert.equal(compileClipEffectLatencyPlan({ clips, tracks }, sampleRate).maximumLatencyFrames, 128);
	const savedEffects = clips[0]?.effects;
	assert.ok(Array.isArray(savedEffects));
	const playback = createSoundscaperPlaybackProjectService();
	for (const projection of [playback.projectForPlayback(project), playback.projectForAudioRenderedFallbackDelivery(project),
		playback.projectForVideoRenderedFallbackDelivery(project)]) {
		assert.ok(projection.featureRequirementsReport?.items.some(item => item.requirementId.startsWith(SOUNDSCAPER_NATIVE_PLUGIN_REQUIREMENT_PREFIX)
			&& item.disposition === 'bypassed'));
		assert.deepEqual(projection.project.clips[0], {
			...project.clips[0], effects: [{ ...original.effect, bypassed: true }, savedEffects[1]],
		});
		assert.equal(compileClipEffectLatencyPlan({ clips: projection.project.clips, tracks }, sampleRate).maximumLatencyFrames, 0);
		assert.deepEqual(projection.project.nativePluginStates, [{ ...original.state, bypassed: true, continuity: 'bypass' }]);
	}
	assert.deepEqual(project, saved);
});

test('playback and both rendered delivery projections validate the project once per request', () => {
	const canonical = applySoundscaperProjectCommand(fixture().project, binding(), { now: NOW });
	let traversalCount = 0;
	const project = {
		...canonical,
		masteringSequences: new Proxy(canonical.masteringSequences, {
			get(target, property, receiver): unknown {
				if (property === 'map') traversalCount += 1;
				return Reflect.get(target, property, receiver);
			},
		}),
	};
	const playback = createSoundscaperPlaybackProjectService();
	const calls = [
		playback.projectForPlayback,
		playback.projectForAudioRenderedFallbackDelivery,
		playback.projectForVideoRenderedFallbackDelivery,
	];
	const traversals = calls.map((projectFor) => {
		traversalCount = 0;
		const projection = projectFor(project);
		assert.ok(projection.featureRequirementsReport);
		assert.equal(projection.project.nativePluginStates[0]?.continuity, 'bypass');
		return traversalCount;
	});
	assert.deepEqual(traversals, [1, 1, 1]);
});

test('render projections reject malformed current projects and keep future documents opaque', () => {
	const canonical = fixture().project;
	const playback = createSoundscaperPlaybackProjectService();
	for (const projectFor of [
		playback.projectForPlayback,
		playback.projectForAudioRenderedFallbackDelivery,
		playback.projectForVideoRenderedFallbackDelivery,
	]) {
		assert.throws(() => projectFor({ ...canonical, masteringSequences: null }), /masteringSequences must be an array/u);
		const future = projectFor({ ...canonical, schemaVersion: 2, masteringSequences: null });
		assert.equal(future.project.id, canonical.id);
		assert.deepEqual(future.project.tracks, []);
		assert.equal(future.featureRequirementsReport, null);
	}
});

function prefixes(manifestValue: unknown): readonly string[] {
	const manifest = manifestValue as ProjectFeatureRequirementsManifest;
	return manifest.requirements.flatMap(({ id }) => {
		if (id.startsWith(SOUNDSCAPER_AUDIO_TRACK_FREEZE_REQUIREMENT_ID_PREFIX)) {
			return [SOUNDSCAPER_AUDIO_TRACK_FREEZE_REQUIREMENT_ID_PREFIX];
		}
		if (id.startsWith(SOUNDSCAPER_NATIVE_PLUGIN_REQUIREMENT_PREFIX)) {
			return [SOUNDSCAPER_NATIVE_PLUGIN_REQUIREMENT_PREFIX];
		}
		return [];
	}).sort();
}

function installFreeze(project: ReturnType<typeof createSoundscaperProject>) {
	const { freeze, derivedSource, sourceContentIdentities } = fixture();
	return applySoundscaperProjectCommand(project, {
		type: 'audio-freeze/install',
		trackId: 'voice', expectedFreeze: null, replacementFreeze: freeze, derivedSource,
		sourceContentIdentities,
	} as never, { now: NOW });
}

function binding(trackId = 'track-1', bypassed = false) {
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

function state(bypassed = false) {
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

function changedState(bypassed = false) {
	const original = state(bypassed);
	const sha256 = 'd'.repeat(64);
	return {
		type: 'native-plugin-state/upsert',
		state: { ...original, stateBody: { ...original.stateBody, bodyId: `native-plugin-state:${sha256}`, sha256 } },
	} as const;
}

async function nativeFreezeFixture(context: TestContext, bypassed = false) {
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

function fixture(liveDigest = LIVE_DIGEST, derivedDigest = DERIVED_DIGEST) {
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

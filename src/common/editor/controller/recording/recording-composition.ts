/* SPDX-License-Identifier: AGPL-3.0-only */

import { createAddSourceCommand, preparePunchCommand } from '../../commands.js'; import { publishedCopyFor } from '../shared/presentation-localization.ts'; import { setLocalizedStatus } from '../../../i18n/presentation-message.ts';
import { createEbuR128Meter } from '../../ebu-r128.js';
import { AUDIO_EDITOR_SAMPLE_RATE, createStableId, findSource, findTrack } from '../../project.js';
import { RECORDING_CHANNEL_COUNT_MAXIMUM, normalizeRecordingInputGain } from '../../recording.js';
import {
	RECORDING_DEFAULT_DEVICE_ID,
	RECORDING_DISPLAY_SOURCE_KEY,
	normalizeRecordingRouting,
	recordingRouteSourceKey, recordingTrackRoute,
	recordingRoutingSettingKey,
	setRecordingSourceOffset,
	setRecordingTrackRoute,
} from '../../recording-routing.js';
import { createStreamingWindowedSincResampler } from '../../resample.js';
import { abortError } from '../shared/app-helpers.ts';
import { createRecordingPunchAndRollService } from './internal/recording-punch-and-roll-service.ts';
import { createRecordingMidiAdmission } from './internal/recording-midi-admission.ts';
import { createLegacyRecordingCaptureService } from './internal/legacy-recording-capture-service.ts';
import { planNewRecordingTracks } from './internal/new-recording-tracks.ts';
import type { RecordingFinalizationCommonRuntime, RoutedRecordingFinalizationRuntime } from './internal/recording-finalization-types.ts';
import {
	createRecordingInputCoordinationService,
	type RecordingInputRoute,
} from './internal/recording-input-coordination-service.ts';
import {
	AUDIO_DEVICE_PREFERENCES_SETTING_KEY,
	appendRecordingPreview,
	createRecordingPreview,
	normalizeLatencyOffset,
	normalizePreferredInputDeviceId,
	normalizePreferredOutputDeviceId,
	normalizeTimedRecordingStart,
	recordingStreamIsLive,
	scaleRecordingFrames,
	streamAudioChannelCount,
} from './recording-model.ts';
import { createRecordingRoutingService } from './internal/recording-routing-service.ts';
import {
	createRecordingSessionService,
	createRoutedRecordingController,
} from './internal/recording-session-service.ts';
import type {
	RecordingCaptureCommonRuntime,
	RecordingMediaStream,
	RecordingSelection,
} from './recording-transaction-types.ts';
import { createRoutedRecordingCaptureService } from './internal/routed-recording-capture-service.ts';
import { hasOnlyExplicitNativeRecordingRoutes } from './internal/routed-recording-source-plan.ts';
import { SOURCE_CHUNK_FRAMES } from '../source/source-audio.ts';
import { createOrdinaryRecordingRecoveryComposition } from './internal/ordinary-recording-recovery-composition.ts';
import { startOwnedOrdinaryRecording } from './internal/recording-start-ownership.ts';
import { createTakeCycleAppComposition } from './internal/take-cycle/take-cycle-app-composition.ts';
import { createTakeCycleOpenRecoveryCoordinator } from './take-cycle-open-recovery-app-port.ts';
import { createTakeCycleRecordingAppSession } from './internal/take-cycle/take-cycle-recording-app-session.ts';
import { createTimedRecordingInputService } from './internal/timed-recording-input-service.ts';
import { createTimedRecordingService } from './internal/timed-recording-service.ts';
import { peakCacheKey } from '../source/waveform-analysis.ts';
import type {
	RecordingCompositionDependencies,
	RecordingCompositionEngine,
	RecordingCompositionProject,
} from './internal/recording-composition-types.ts';

export type {
	RecordingCompositionCopy,
	RecordingCompositionDependencies,
	RecordingCompositionEngine,
	RecordingCompositionProject,
	RecordingCompositionState,
	RecordingCompositionStore,
} from './internal/recording-composition-types.ts';

export { AUDIO_DEVICE_PREFERENCES_SETTING_KEY } from './recording-model.ts';
const LIVE_RECORDING_WAVEFORM_PUBLISH_INTERVAL_MS = 80;
const MAXIMUM_TIMER_DELAY_MS = 2_147_000_000;
type RecordingInputs = ReturnType<typeof createRecordingInputCoordinationService<RecordingMediaStream>>;
type RecordingRouting = ReturnType<typeof createRecordingRoutingService<RecordingCompositionProject, RecordingMediaStream>>;

/**
 * Build the recording domain: input routing and device inventory, the capture
 * and finalization transactions for legacy and routed recorders, take-cycle
 * recording with its open recovery, timed recording, and the session that
 * sequences them. The services refer to one another only through the
 * closures below, so the controller never holds their wiring order.
 */
export function createRecordingComposition(dependencies: RecordingCompositionDependencies) {
	const { state, engine, copy, locale, store, microphoneMeter, soundActivation, capturePool, document } = dependencies;
	const requireProject = (): RecordingCompositionProject => {
		const project = document.get();
		if (!project) throw new Error('Recording requires an open project.');
		return project;
	};
	const projectSampleRateOf = ({ sampleRate }: Readonly<{ readonly sampleRate?: number }>): number => (
		sampleRate !== undefined && Number.isSafeInteger(sampleRate) && sampleRate > 0 ? sampleRate : AUDIO_EDITOR_SAMPLE_RATE
	);
	const activeSelectionOf = ({ selection }: Readonly<{ readonly selection?: unknown }>): RecordingSelection | null => (
		isRecordingSelection(selection) && selection.endFrame > selection.startFrame ? selection : null
	);
	const routing: RecordingRouting = createRecordingRoutingService({
		lifetime: dependencies.lifetime,
		AUDIO_DEVICE_PREFERENCES_SETTING_KEY,
		RECORDING_CHANNEL_COUNT_MAXIMUM,
		RECORDING_DEFAULT_DEVICE_ID,
		RECORDING_DISPLAY_SOURCE_KEY,
		assignPreferredInputToTrack: dependencies.assignPreferredInputToTrack,
		engine,
		getMicrophoneMeterSession: microphoneMeter.getSession,
		invalidateMicrophoneMeter: microphoneMeter.invalidate,
		synchronizeMicrophoneMeterTarget: microphoneMeter.synchronizeTarget,
		mediaDevices: dependencies.mediaDevices,
		microphoneMeterDeviceId: microphoneMeter.getDeviceId,
		normalizePreferredInputDeviceId,
		normalizePreferredOutputDeviceId,
		normalizeRecordingRouting,
		persistSetting: dependencies.persistSetting,
		productSettingKey: dependencies.productSettingKey,
		getProject: document.get,
		projectSampleRate: () => state.audioHost === 'browser' || state.audioHost === 'electron'
			? dependencies.projectSampleRate() : state.preferredRecordingSampleRate,
		publishDocumentSnapshot: dependencies.publishDocumentSnapshot,
		recordingCapturePool: capturePool,
		recordingRouteSourceKey,
		recordingRoutingSettingKey,
		setRecordingSourceOffset,
		setRecordingTrackInput: (trackId: string, route: RecordingInputRoute | null) => (
			inputs.setRecordingTrackInput(trackId, route)
		),
		state,
		stopMicrophoneMetering: microphoneMeter.stopMicrophoneMetering,
		store,
		updatePreferences: dependencies.updatePreferences,
	});
	const releaseUnretainedRecordingInputs = (options: Readonly<{ readonly force?: boolean }> = {}): void => {
		routing.releaseUnretainedRecordingInputs({ force: options.force === true });
	};
	const syncRecordingPoolSnapshot = (): void => { routing.syncRecordingPoolSnapshot(); };
	const publishRecordingPreview = (): void => {
		const now = globalThis.performance?.now?.() ?? Date.now();
		if (now - state.recordingPreviewLastPublishedAt < LIVE_RECORDING_WAVEFORM_PUBLISH_INTERVAL_MS) return;
		state.recordingPreviewLastPublishedAt = now;
		dependencies.publishDocumentSnapshot();
	};

	const punchAndRoll = createRecordingPunchAndRollService({ state, getProject: document.get,
		captureCurrent: document.captureCurrent, assertCurrent: document.assertCurrent,
		stopRecording: () => session.stopRecording(), startRecording: options => session.startRecording(options),
		pauseTransport: () => engine.pause(), seek: frame => { engine.seek(frame); dependencies.updatePlayhead(frame); },
		persistDuration: seconds => dependencies.persistSetting('recording-lead-in-seconds', seconds, { policy: 'required' }),
		publish: dependencies.publishDocumentSnapshot });
	const ordinaryRecovery = createOrdinaryRecordingRecoveryComposition(dependencies);
	const captureRuntime: RecordingCaptureCommonRuntime & Readonly<{ engine: RecordingCompositionEngine }> = {
		state,
		rememberPunch: punchAndRoll.rememberPunch,
		soundActivation,
		engine,
		capturePool,
		defaultDeviceId: RECORDING_DEFAULT_DEVICE_ID,
		sourceChunkFrames: SOURCE_CHUNK_FRAMES,
		messages: {
			get armTrack() { return copy.armTrackForRecording; },
			get preparedInputClosed() { return copy.recordingPreparedInputClosed; },
			get recording() { return copy.recording; },
			recordingLabel: publishedCopyFor(copy).recordingLabel,
			get timedRecordingPast() { return copy.timedRecordingPast; },
			get assignInput() { return copy.recordingAssignInput; },
			get noInputsAvailable() { return copy.recordingNoInputsAvailable; },
		},
		getProject: requireProject,
		findTrack: (project, trackId) => findTrack(project, trackId) || null,
		projectSampleRate: projectSampleRateOf,
		recordingInputSampleRate: () => state.audioHost === 'browser' || state.audioHost === 'electron'
			? dependencies.projectSampleRate() : state.preferredRecordingSampleRate,
		activeSelection: activeSelectionOf,
		beginPlaybackCachePreparation: dependencies.beginPlaybackCachePreparation,
		currentTimeMs: dependencies.currentTimeMs,
		createStableId,
		createRecordingName: () => `${publishedCopyFor(copy).recordingLabel} ${new Date().toLocaleTimeString(locale)}`,
		openSourceWriter: ordinaryRecovery.openWriter,
		createPreview: createRecordingPreview,
		createPreviewResampler: createStreamingWindowedSincResampler,
		appendPreview: appendRecordingPreview,
		scaleFrames: scaleRecordingFrames,
		streamAudioChannelCount,
		recordingStreamIsLive,
		createRecorder: dependencies.createRecorder,
		preflightStorage: dependencies.preflightStorage,
		startMicrophoneMetering: () => microphoneMeter.startMicrophoneMetering({ force: true }),
		syncRecordingPoolSnapshot,
		releaseUnretainedRecordingInputs: () => releaseUnretainedRecordingInputs(),
		publishDocumentSnapshot: dependencies.publishDocumentSnapshot,
		publishRecordingPreview,
		updatePlayhead: () => { dependencies.updatePlayhead(); },
		stopRecording: () => session.stopRecording(),
		finalizeRecording: () => session.finalizeRecording(),
		handleError: dependencies.handleError,
		setStatus: dependencies.setStatus,
		updateTransportState: dependencies.updateTransportState,
	};
	const legacyCapture = createLegacyRecordingCaptureService(captureRuntime);
	const routedCapture = createRoutedRecordingCaptureService({
		...captureRuntime,
		recordingRouteSourceKey,
		createRoutedController: createRoutedRecordingController,
		createLoudnessMeter: createEbuR128Meter,
		getLoudnessMeter: () => ({
			meter: microphoneMeter.getRoutedLoudnessMeter(),
			key: microphoneMeter.getRoutedLoudnessMeterKey(),
		}),
		setLoudnessMeter: microphoneMeter.setRoutedLoudnessMeter,
	});

	const finalizationRuntime: RecordingFinalizationCommonRuntime = {
		sourceChunkFrames: SOURCE_CHUNK_FRAMES,
		labelTrackName: publishedCopyFor(copy).labels,
		captureProjectScope: () => {
			const captured = document.get();
			if (!captured) throw abortError();
			const token = document.captureCurrent();
			return Object.freeze({
				project: captured,
				projectId: captured.id,
				assertCurrent: () => {
					document.assertCurrent(token);
					if (document.get() !== captured) throw abortError();
				},
			});
		},
		projectSampleRate: projectSampleRateOf,
		pauseTransport: () => engine.pause(),
		setTransportPosition: (frame) => {
			engine.seek(frame);
			dependencies.updatePlayhead(frame);
		},
		disposeRecorder: async (recorder) => { await recorder.dispose?.({ stopTracks: false }); },
		appendPreview: appendRecordingPreview,
		scaleFrames: scaleRecordingFrames,
		createStableId,
		createAddSourceCommand,
		preparePunchCommand,
		preparePunchSequence: async (project, segments) => {
			const { prepareRecordingPunchSequence } = await import('./internal/recording-punch-sequence.ts');
			const current = document.get();
			if (!current || current !== project) throw abortError();
			return prepareRecordingPunchSequence(current, segments, dependencies.projectRuntime.applyCommand);
		},
		activateStoredSource: async (source, metadata) => { await dependencies.activateStoredSource(source, metadata); },
		commitBatch: (project, commands, selection) => {
			if (project !== document.get()) throw abortError();
			dependencies.commit({ type: 'batch', commands }, selection);
		},
		setStatusDone: () => setLocalizedStatus(dependencies.setStatus, copy, "done", undefined, 'success'),
		deactivateSource: async (sourceId) => {
			dependencies.sourceBuffers.delete(sourceId);
			dependencies.sourceChunkProviders.delete(sourceId);
			engine.setChunkSources(dependencies.sourceChunkProviders);
			await dependencies.sourceChunkProviders.drain();
			dependencies.sourcePeaks.delete(sourceId);
		},
		deleteStoredSource: ordinaryRecovery.deleteCapturedSource,
	};
	const routedFinalizationRuntime: RoutedRecordingFinalizationRuntime = {
		...finalizationRuntime,
		setRouteHealth: (trackId, health) => { state.recordingRouteHealth[trackId] = health; },
		deleteSourceAnalysis: async (sourceId) => store.deleteAnalysis?.(peakCacheKey(sourceId)),
	};

	const takeCycle = createTakeCycleAppComposition({
		lifetime: dependencies.lifetime,
		store,
		...(dependencies.getProjectWriteFence ? { getProjectWriteFence: dependencies.getProjectWriteFence } : {}),
		...(dependencies.recordPersistedSnapshot ? { recordPersistedSnapshot: dependencies.recordPersistedSnapshot } : {}),
		session: dependencies.session,
		projectGeneration: {
			capture: () => document.captureCurrent(),
			assertCurrent: (token) => document.assertCurrent(token),
		},
		state,
		recording: captureRuntime,
		getProject: document.get,
		setProject: document.set,
		activeSelection: activeSelectionOf,
		findAudioSource: (project, mediaId) => findSource(project, mediaId),
		trackName: (project, trackId) => findTrack(project, trackId)?.name || publishedCopyFor(copy).recordingLabel,
		getRoutes: () => state.recordingRouting.routes,
		soundActivationEnabled: () => state.recordingKind === 'sound-activated',
		recordingRouteSourceKey,
		createId: createStableId,
		createRecordingName: (name) => `${name} ${new Date().toLocaleTimeString(locale)}`,
		preflightRecording: (bytes, signal) => dependencies.preflightStorage(bytes, 'recording', signal),
		releaseInputs: () => releaseUnretainedRecordingInputs(),
		activateStoredSource: (source, metadata) => (
			dependencies.activateStoredSource(source, metadata, { requireChunkStream: true })
		),
		// The selected product runtime owns validation and commands; durable
		// publication preserves its document family and schema.
		applyProjectCommand: (project, command, options) => (
			dependencies.projectRuntime.applyCommand(project, command, {
				...options, microfadeNewClips: dependencies.getMicrofadeNewClips(),
			})
		),
		validateProject: (project) => { dependencies.projectRuntime.cloneProject(project); },
		publishProject: () => { dependencies.retention.retainLiveClipIds(); dependencies.publishProjectState(); },
		synchronizeProject: async (project) => {
			await dependencies.applyProjectToPlaybackEngine(project);
			dependencies.publishProjectState();
		},
		now: () => new Date(dependencies.currentTimeMs()),
	});
	dependencies.openRecovery.bind(createTakeCycleOpenRecoveryCoordinator({
		state,
		inspect: async (projectId) => await ordinaryRecovery.inspect(projectId) ?? await takeCycle.inspectOpenRecovery(projectId),
		recover: (pending, decision) => pending.kind === 'recording-pending-open-recovery'
			? ordinaryRecovery.resolve(pending, decision) : takeCycle.recoverOnOpen(pending, decision),
		getCurrentProjectId: () => document.get()?.id ?? null,
		isDisposed: () => state.disposed,
		isCurrentProjectWritable: () => Boolean(
			document.get() && state.projectLock && !state.readOnly && !state.projectLock.readOnly,
		),
		publish: dependencies.publishDocumentSnapshot,
	}));
	const takeCycleSession = createTakeCycleRecordingAppSession({
		cycle: takeCycle,
		prepareCurrentProject: dependencies.flushProject,
		get recordingMessage() { return copy.recording; },
		setTransportState: dependencies.updateTransportState,
		setStatus: dependencies.setStatus,
	});

	const session = createRecordingSessionService({
		state,
		prepareRecordingStart: createRecordingMidiAdmission({ pending: dependencies.pendingDocumentEdits,
			getProject: requireProject, getRoutes: () => state.recordingRouting.routes,
			getPreferredInput: () => ({ deviceId: state.preferredInputDeviceId || RECORDING_DEFAULT_DEVICE_ID, channelCount: state.preferredInputChannelCount }),
			sampleRate: () => captureRuntime.recordingInputSampleRate?.() ?? dependencies.projectSampleRate(), capturePool, engine, releaseInputs: releaseUnretainedRecordingInputs }),
		getProjectId: () => document.get()?.id || null,
		abortError,
		addTrack: dependencies.addTrack,
		prepareRecordingOptions: (options) => {
			if (options.punch || !state.preferences.recording.alwaysRecordToNewTrack) return options;
			const plan = planNewRecordingTracks(requireProject(), state.recordingRouting, options, createStableId, publishedCopyFor(copy).recordingLabel);
			if (!plan) return options;
			dependencies.commit(plan.command, { selectTrackId: plan.selectTrackId });
			state.recordingRouting = normalizeRecordingRouting(plan.routing, requireProject().tracks);
			void routing.persistRecordingRouting().catch(dependencies.handleError);
			dependencies.publishDocumentSnapshot();
			return plan.options;
		},
		stopProjectBinPreview: dependencies.stopProjectBinPreview,
		cancelTimedRecording: () => timed.cancelTimedRecording(),
		beginRecording: async (options, scope) => {
			if (state.audioHost !== 'browser' && state.audioHost !== 'electron'
				&& !state.audioInputDevices.some(device => device.deviceId === state.preferredInputDeviceId)
				&& !hasOnlyExplicitNativeRecordingRoutes(requireProject(), options, state.recordingRouting.routes)) {
				throw new Error('The selected native audio input is unavailable.');
			}
			await startOwnedOrdinaryRecording({ begin: ordinaryRecovery.begin, scope,
				capture: () => {
					const route = recordingTrackRoute(state.recordingRouting.routes, options.trackId);
					const routed = route && (route.kind === 'display' || route.deviceId !== RECORDING_DEFAULT_DEVICE_ID
						|| route.channelStart > 0 || route.channelCount !== 2);
					return options.trackId && !routed ? legacyCapture.capture(options, scope) : routedCapture.capture(options, scope);
				},
				abandon: ordinaryRecovery.abandon });
		},
		beginTakeCycleRecording: takeCycleSession.begin,
		performLegacyFinalization: async (input) => {
			if (input.discardRequested) await ordinaryRecovery.prepareDiscard();
			try { await (await import('./internal/legacy-recording-finalization.ts')).createLegacyRecordingFinalization(finalizationRuntime).finalize(input); }
			finally { await (input.discardRequested ? ordinaryRecovery.abandon() : ordinaryRecovery.complete()); }
		},
		performRoutedFinalization: async (input) => {
			if (input.discardRequested) await ordinaryRecovery.prepareDiscard();
			try { await (await import('./internal/routed-recording-finalization.ts')).createRoutedRecordingFinalization(routedFinalizationRuntime).finalize(input); }
			finally { await (input.discardRequested ? ordinaryRecovery.abandon() : ordinaryRecovery.complete()); }
		},
		releaseUnretainedRecordingInputs,
		retainInputs: () => state.preferences.recording.retainInputs,
		playTransport: (onBeforeStart, rate = 1) => rate === 1
			? engine.play(onBeforeStart ? { clockedStart: true, onBeforeStart } : undefined)
			: engine.playAt(0, engine.getPositionFrames(), onBeforeStart, rate),
		getTransportContext: () => engine.getAudioContext({ resume: false }),
		getTransportLatencyFrames: () => engine.getPlaybackGraphLatencyFrames?.() ?? 0,
		signal: dependencies.lifetime.signal,
		pauseTransport: () => engine.pause(),
		getTransportState: () => engine.getState().state,
		updateTransportState: dependencies.updateTransportState,
		persistLeadIn: (enabled) => dependencies.persistSetting('recording-lead-in', enabled),
		publishDocumentSnapshot: dependencies.publishDocumentSnapshot,
		publishTelemetrySnapshot: dependencies.publishTelemetrySnapshot,
		syncRecordingPoolSnapshot,
		resetSoundActivationSources: soundActivation.resetSources,
		setSoundActivationCaptureEnabled: soundActivation.setCaptureEnabled,
		canStartSoundActivatedRecording: () => {
			const project = document.get();
			return Boolean(project && !activeSelectionOf(project));
		},
		handleError: dependencies.handleError,
	});

	const timedInputs = createTimedRecordingInputService({
		getProject: requireProject,
		findTrack: (project, trackId) => findTrack(project, trackId) || null,
		projectSampleRate: projectSampleRateOf,
		recordingInputSampleRate: captureRuntime.recordingInputSampleRate,
		getPreferredInputChannelCount: () => state.preferredInputChannelCount,
		getRecordingRoutes: () => state.recordingRouting.routes,
		setRecordingRouteHealth: (trackId, health) => { state.recordingRouteHealth[trackId] = health; },
		capturePool,
		defaultDeviceId: RECORDING_DEFAULT_DEVICE_ID,
		recordingRouteSourceKey,
		streamAudioChannelCount,
		recordingStreamIsLive,
		messages: {
			get armTrack() { return copy.armTrackForRecording; },
			get assignInput() { return copy.recordingAssignInput; },
			get preparedInputClosed() { return copy.recordingPreparedInputClosed; },
			get assignedInputsUnavailable() { return copy.timedRecordingAssignedInputsUnavailable; },
		},
	});
	const timed = createTimedRecordingService({
		state,
		getProjectId: () => document.get()?.id || null,
		normalizeStartTime: normalizeTimedRecordingStart,
		currentTimeMs: dependencies.currentTimeMs,
		prepareInputs: timedInputs.prepareTimedRecordingInputs,
		prepareContext: async () => {
			const context = await engine.getAudioContext();
			await context.resume();
		},
		startRecording: session.startRecording,
		cancelRecordingStart: session.cancelRecordingStart,
		finalizeRecording: session.finalizeRecording,
		activatePreparedRecording: async (_scheduled, scope) => {
			await engine.play();
			try { scope.assertCurrent(); } catch (error) { engine.stop(); throw error; }
			for (const entry of state.recordingEntries || []) state.recordingRouteHealth[entry.trackId] = 'recording';
			setLocalizedStatus(dependencies.setStatus, copy, "recording");
			dependencies.updateTransportState('recording');
			dependencies.publishDocumentSnapshot();
		},
		scheduleTimer: dependencies.scheduleTimer,
		clearTimer: dependencies.clearTimer,
		maximumTimerDelayMs: MAXIMUM_TIMER_DELAY_MS,
		retainInputs: () => state.preferences.recording.retainInputs,
		releaseUnretainedRecordingInputs,
		syncRecordingPoolSnapshot,
		publishDocumentSnapshot: dependencies.publishDocumentSnapshot,
		setStatus: dependencies.setStatus,
		handleError: dependencies.handleError,
		abortError,
		messages: {
			get projectReadOnly() { return copy.projectReadOnly; },
			get past() { return copy.timedRecordingPast; },
			get endBeforeStart() { return copy.timedRecordingEndBeforeStart; },
			get preparing() { return copy.timedRecordingPreparing; },
			get missed() { return copy.timedRecordingMissed || copy.timedRecordingPast; },
			get cancelled() { return copy.timedRecordingCancelled; },
		},
	});

	const inputs: RecordingInputs = createRecordingInputCoordinationService({
		state,
		capturePool,
		captureOperation: () => {
			const lifetimeToken = dependencies.lifetime.capture();
			const targetProject = document.get();
			const projectToken = targetProject ? document.captureCurrent() : null;
			return Object.freeze({
				assertCurrent() {
					dependencies.lifetime.assertActive(lifetimeToken);
					if (projectToken) document.assertCurrent(projectToken);
					if (document.get() !== targetProject) throw abortError();
				},
			});
		},
		meter: microphoneMeter,
		routing: {
			persistRecordingRouting: routing.persistRecordingRouting,
			releaseUnretainedRecordingInputs: routing.releaseUnretainedRecordingInputs,
			syncRecordingPoolSnapshot: routing.syncRecordingPoolSnapshot,
			updateRecordingDeviceRows: routing.updateRecordingDeviceRows,
		},
		cancelTimedRecording: timed.cancelTimedRecording,
		getTrack: (trackId) => findTrack(document.get(), trackId) || null,
		projectSampleRate: () => state.audioHost === 'browser' || state.audioHost === 'electron'
			? dependencies.projectSampleRate() : state.preferredRecordingSampleRate,
		publishDocumentSnapshot: dependencies.publishDocumentSnapshot,
		recordingRouteSourceKey,
		setRecordingTrackRoute,
		streamAudioChannelCount,
	});

	const setMonitoring = (enabled: unknown): boolean => {
		state.monitoring = Boolean(enabled);
		state.recorder?.setMonitoring?.(state.monitoring);
		void dependencies.persistSetting('input-monitor', state.monitoring);
		dependencies.publishDocumentSnapshot();
		return state.monitoring;
	};
	const setLatencyOffset = (value: unknown): number => {
		state.latencyOffsetMs = normalizeLatencyOffset(value);
		void dependencies.persistSetting('recording-latency-offset-ms', state.latencyOffsetMs);
		dependencies.publishDocumentSnapshot();
		return state.latencyOffsetMs;
	};
	const setRecordingInputGain = (value: unknown) => {
		const gain = microphoneMeter.setRecordingInputGain(value, normalizeRecordingInputGain);
		if (state.recordingKind === 'take-cycle' && state.recordingStarting) takeCycle.routed.setInputGain(gain);
		return gain;
	};
	const invalidateTakeCycleRecording = async (reason: unknown): Promise<void> => {
		state.recordingStartGeneration += 1;
		takeCycle.cancel(reason);
		await session.stopRecording().catch(dependencies.handleError);
	};

	return Object.freeze({
		routing,
		punchAndRoll,
		inputs,
		session: Object.freeze({ ...session,
			stopRecording: () => { punchAndRoll.cancelPendingRetry(); return session.stopRecording(); },
			cancelRecordingStart: () => { punchAndRoll.cancelPendingRetry(); return session.cancelRecordingStart(); },
		}),
		timed,
		takeCycle,
		publishRecordingPreview,
		releaseUnretainedRecordingInputs,
		syncRecordingPoolSnapshot,
		setMonitoring,
		setLatencyOffset,
		setRecordingInputGain,
		invalidateTakeCycleRecording,
	});
}

export type RecordingComposition = ReturnType<typeof createRecordingComposition>;

function isRecordingSelection(value: unknown): value is RecordingSelection {
	return typeof value === 'object' && value !== null
		&& typeof (value as RecordingSelection).startFrame === 'number'
		&& typeof (value as RecordingSelection).endFrame === 'number';
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import { normalizePlayAtSpeedRate } from '../../../engine/buffer-math.ts';
import type { EngineAudioContext } from '../../../engine/public-api.ts'; import { createLocalizedError, setLocalizedStatus } from '../../../../i18n/presentation-message.ts';
import { hasCoreEditingProjectAuthority } from '../../../project-schema-version.ts';
import { resolveSelectionRange } from '../../../selection-range.ts';
import { takeCompPromotedEndFrame } from '../../../take-comp-content-range.ts';
import { bindPlaybackToTimeSelection, playSpectralSelection, requireSpectralPlaybackSelection } from './selection-playback.ts';
import { createTimePitchScrub } from './time-pitch-scrub.ts';
import { createCutPreviewMetronome, emitMetronomeClick, stopPendingMetronomeClicks } from './metronome-scheduler.ts';
import type {
	TransportLoopCommand,
	TransportProject,
	TransportSelection,
	TransportServiceRuntime,
} from './transport-service-types.ts';

export type {
	TransportCommand,
	TransportCopy,
	TransportEngine,
	TransportLoop,
	TransportLoopCommand,
	TransportProject,
	TransportSelection,
	TransportServiceRuntime,
	TransportServiceState,
} from './transport-service-types.ts';

/** Wake often enough that every pulse is queued well before the audio clock reaches it. */
const METRONOME_TICK_MS = 25;
const METRONOME_LOOKAHEAD_SECONDS = 0.15;
/** A playhead this far from where the cursor expects it is a seek, not timer jitter. */
const METRONOME_RESYNC_SECONDS = 0.25;
/** A tempo map cannot legitimately pack more pulses than this into one lookahead. */
const METRONOME_MAXIMUM_PULSES_PER_TICK = 64;

export function createEditorTransportService<Project extends TransportProject = TransportProject>(
	runtime: TransportServiceRuntime<Project>,
) {
	const {
		AUDIO_EDITOR_SAMPLE_RATE, abortError, activeSelection, assertPlayAtSpeedStaffPadMemorySafe,
		beginPlaybackCachePreparation, calculateAudioEditorMetronomeSchedule, cancelPlaybackCachePreparation, cancelTimedRecording,
		commit, copy, editorTimelineDurationFrames, engine,
		formatPlaybackRate, hasMissingTimelineSources, persistSetting, playAtSpeedPitchPreserver,
		productSettingKey, getProject, projectDurationFrames, publishDocumentSnapshot,
		setExactSelection, setStatus, startRecording, state,
		stopProjectBinPreview, stopRecording, throwIfAborted,
	} = runtime;
	const playbackSelection = () => resolveSelectionRange(getProject(), { selectedClipId: state.selectedClipId }) ?? activeSelection();
	let metronomeSchedulerGeneration = 0;
	const cutMetronome = createCutPreviewMetronome();
	let foregroundPlayPreparation: symbol | null = null;
	let transportRequestGeneration = 0;
	const scrubbing = createTimePitchScrub({ engine, getProject, normalizeFrame: normalizePlaybackFrame,
		blocked: () => state.disposed || Boolean(state.recordingStarting || state.recordingAdmissionPending || state.timedRecordingPreparing || state.timedRecording || state.recorder),
		assertSources: () => { if (hasMissingTimelineSources()) throw createLocalizedError(Error, copy, 'localSourcesMissing'); },
		prepare: (project, abortController) => beginPlaybackCachePreparation(project, { abortController }),
	});

	function requireProject(): Project {
		const project = getProject();
		if (!project) throw new Error('The transport requires an open project.');
		return project;
	}

	function setPlayAtSpeedRate(value: unknown) {
		const rate = normalizePlayAtSpeedRate(value, state.preferences?.playback?.playAtSpeedMode === 'staffpad');
		if (rate === state.playAtSpeedRate) return rate;
		state.playAtSpeedRate = rate;
		publishDocumentSnapshot();
		return rate;
	}

	function cancelPlayAtSpeedPreparation({ status = false }: Readonly<{ readonly status?: boolean }> = {}) {
		const active = state.playAtSpeedAbort;
		state.playAtSpeedGeneration += 1;
		state.playAtSpeedAbort = null;
		active?.abort();
		if (active) {
			if (status) setLocalizedStatus(setStatus, copy, "ready");
			else publishDocumentSnapshot();
		}
		return Boolean(active);
	}

	function retireTimelinePlayback() {
		scrubbing.cancel();
		transportRequestGeneration += 1;
		foregroundPlayPreparation = null;
		cancelPlaybackCachePreparation();
		cancelPlayAtSpeedPreparation();
		return engine.stop();
	}

	async function handlePlayAtSpeed(requestedRate: unknown = state.playAtSpeedRate) {
		scrubbing.cancel();
		const requestGeneration = ++transportRequestGeneration;
		foregroundPlayPreparation = null;
		if (state.recordingStarting || state.recordingAdmissionPending || state.timedRecordingPreparing || state.timedRecording || state.recorder) return false;
		if (hasMissingTimelineSources()) throw createLocalizedError(Error, copy, 'localSourcesMissing');
		const rate = setPlayAtSpeedRate(requestedRate);
		if (state.projectBinPreview) {
			await stopProjectBinPreview();
			if (requestGeneration !== transportRequestGeneration) return false;
		}
		const currentPlayback = engine.getState();
		const playAtSpeedActive = currentPlayback.state === 'playing'
			&& ['naive', 'staffpad'].includes(currentPlayback.playbackMode);
		if (playAtSpeedActive) {
			cancelPlaybackCachePreparation();
			return engine.pause();
		}
		if (state.playAtSpeedAbort) {
			cancelPlayAtSpeedPreparation({ status: true });
			return false;
		}
		if (currentPlayback.state === 'playing') engine.pause();
		const preservePitch = state.preferences.playback?.playAtSpeedMode === 'staffpad';
		if (preservePitch) assertPlayAtSpeedStaffPadMemorySafe(
			projectDurationFrames(getProject()),
			projectSampleRate(),
			rate,
		);
		const snapshot = requireProject();
		const generation = ++state.playAtSpeedGeneration;
		const abort = new AbortController();
		state.playAtSpeedAbort = abort;
		if (preservePitch) setLocalizedStatus(setStatus, copy, "playAtSpeedPreparing");
		else publishDocumentSnapshot();
		try {
			await beginPlaybackCachePreparation(snapshot, { abortController: abort });
			throwIfAborted(abort.signal);
			if (snapshot !== getProject()) throw abortError();
			engine.setPlayRange?.(null);
			if (typeof engine.playAtSpeed !== 'function') return engine.play({ clockedStart: state.metronomeEnabled });
			await engine.playAtSpeed(rate, {
				clockedStart: state.metronomeEnabled,
				preservePitch,
				pitchPreserver: playAtSpeedPitchPreserver,
				signal: abort.signal,
			});
			if (generation === state.playAtSpeedGeneration && !abort.signal.aborted) {
				setLocalizedStatus(setStatus, copy, "playAtSpeedPlaying", { rate: formatPlaybackRate(rate) }, 'success');
			}
			return true;
		} catch (error) {
			if ((error as Readonly<{ name?: string }>)?.name === 'AbortError' || abort.signal.aborted) return false;
			throw error;
		} finally {
			if (generation === state.playAtSpeedGeneration) {
				state.playAtSpeedAbort = null;
				publishDocumentSnapshot();
			}
		}
	}
	async function handleTransport(action: string) {
		scrubbing.cancel();
		const playbackStart = ['play', 'play-selection', 'play-spectral-selection', 'cut-preview'].includes(action);
		const generation = playbackStart || ['stop', 'record', 'play-stop-select'].includes(action)
			? ++transportRequestGeneration : transportRequestGeneration;
		if ((state.recordingStarting || state.recordingAdmissionPending || state.timedRecordingPreparing || state.timedRecording || state.recorder)
			&& action !== 'stop' && action !== 'record') return;
		if (action === 'play-stop-select') {
			if (!['playing', 'paused'].includes(engine.getState().state)) return handleTransport('play');
			const frame = engine.getPositionFrames();
			const trackIds = getProject()?.selection?.trackIds ?? [];
			await handleTransport('stop');
			engine.seek(frame);
			return setExactSelection(frame, frame, { trackIds, clipIds: [], frequencyRange: null });
		}
		if ((playbackStart || action === 'record') && state.projectBinPreview) {
			await stopProjectBinPreview();
			if (generation !== transportRequestGeneration) return;
		}
		if (playbackStart && hasMissingTimelineSources()) {
			throw createLocalizedError(Error, copy, 'localSourcesMissing');
		}
		if (action === 'cut-preview') {
			foregroundPlayPreparation = null;
			const selection = playbackSelection();
			if (!selection || selection.endFrame <= selection.startFrame) throw createLocalizedError(Error, copy, 'timeSelectionRequired');
			cancelPlayAtSpeedPreparation();
			cancelPlaybackCachePreparation();
			const snapshot = requireProject();
			await beginPlaybackCachePreparation(snapshot);
			if (generation !== transportRequestGeneration || snapshot !== getProject()) return;
			return engine.playCutPreview({ startFrame: selection.startFrame, endFrame: selection.endFrame, trackIds: selection.trackIds });
		}
		if (action === 'play' || action === 'play-selection' || action === 'play-spectral-selection') {
			if (action === 'play' && state.playAtSpeedRate !== 1) {
				const playback = engine.getState();
				// A bounded audition can be playing at its ordinary speed with a different
				// rate chosen for the next start. Pause the active run in that case.
				if (!playback.cutPreview && (playback.state !== 'playing' || playback.playbackRate !== 1)) return handlePlayAtSpeed();
			}
			cancelPlayAtSpeedPreparation();
			if (engine.getState().state === 'playing') {
				foregroundPlayPreparation = null;
				cancelPlaybackCachePreparation();
				return engine.pause();
			}
			if (foregroundPlayPreparation !== null && runtime.playbackCachePreparationPending()) {
				foregroundPlayPreparation = null;
				cancelPlaybackCachePreparation();
				return;
			}
			const snapshot = requireProject();
			if (action === 'play-selection' && !playbackSelection()) throw createLocalizedError(Error, copy, 'timeSelectionRequired');
			const spectral = action === 'play-spectral-selection' ? requireSpectralPlaybackSelection(snapshot.selection, copy) : null;
			const preparation = Symbol('foreground-play-preparation');
			foregroundPlayPreparation = preparation;
			try {
				await beginPlaybackCachePreparation(snapshot);
				if (generation !== transportRequestGeneration || foregroundPlayPreparation !== preparation || snapshot !== getProject()) return;
				if (spectral) return await playSpectralSelection(engine, spectral, () => generation === transportRequestGeneration && foregroundPlayPreparation === preparation, { clockedStart: state.metronomeEnabled });
				engine.setPlaybackFrequencyRange?.(null);
				bindPlaybackToTimeSelection(engine, action === 'play-selection' ? playbackSelection() : null, true);
				return await engine.play({ clockedStart: state.metronomeEnabled });
			} finally {
				if (foregroundPlayPreparation === preparation) foregroundPlayPreparation = null;
			}
		}
		if (action === 'stop') {
			foregroundPlayPreparation = null;
			cancelPlaybackCachePreparation();
			cancelPlayAtSpeedPreparation();
			if (state.timedRecording || state.timedRecordingPreparing) return cancelTimedRecording();
			return state.recorder || state.recordingStarting || state.recordingStartPromise || state.recordingAdmissionPending ? stopRecording() : engine.stop();
		}
		if (action === 'jump-start') return engine.seek(0);
		if (action === 'jump-end') return engine.seek(projectTransportEndFrame());
		if (action === 'rewind') return engine.seek(engine.getPositionFrames() - projectSampleRate() * 5);
		if (action === 'forward') return engine.seek(engine.getPositionFrames() + projectSampleRate() * 5);
		if (action === 'loop') {
			const project = requireProject();
			const selection = resolveSelectionRange(project, { selectedClipId: state.selectedClipId });
			const enabled = !project.loop?.enabled;
			const storedLoop = project.loop && project.loop.endFrame > project.loop.startFrame ? project.loop : null;
			const range = storedLoop || selection || {
				startFrame: 0,
				endFrame: Math.max(1, Math.round(projectSampleRate() * 4)),
			};
			const next = commitLoopRange({ ...range, enabled });
			engine.setLoop(next.loop);
			return;
		}
		if (action === 'record') return state.recorder ? stopRecording() : startRecording();
	}

	function clearLoopRegion() {
		requireProject();
		const next = commit({ type: 'loop/set', startFrame: 0, endFrame: 0, enabled: false }, {}, { skipPlaybackEngine: true });
		engine.setLoop(next.loop);
		return next.loop;
	}

	function setLoopRegionToSelection() {
		// Selected clips are a selection: the loop takes the range they span
		// when no time range was drawn, rather than refusing the command.
		const selection = resolveSelectionRange(getProject(), { selectedClipId: state.selectedClipId });
		if (!selection) throw createLocalizedError(Error, copy, 'timeSelectionRequired');
		const next = commitLoopRange({
			enabled: true,
			startFrame: selection.startFrame,
			endFrame: selection.endFrame,
		});
		engine.setLoop(next.loop);
		return next.loop;
	}

	function setLoopRegion(startFrame: number, endFrame: number) {
		const start = normalizePlaybackFrame(Math.min(startFrame, endFrame));
		const end = normalizePlaybackFrame(Math.max(startFrame, endFrame));
		if (end <= start) throw createLocalizedError(Error, copy, 'timeSelectionRequired');
		const next = commitLoopRange({ enabled: true, startFrame: start, endFrame: end });
		engine.setLoop(next.loop);
		return next.loop;
	}

	function setSelectionToLoopRegion() {
		const { loop, selection } = requireProject();
		if (!loop?.enabled || loop.endFrame <= loop.startFrame) throw createLocalizedError(Error, copy, 'timeSelectionRequired');
		return setExactSelection(loop.startFrame, loop.endFrame, {
			trackIds: selection?.trackIds ?? [],
			...(selection?.frequencyRange ? { clipIds: selection.clipIds ?? [], frequencyRange: selection.frequencyRange } : {}),
		});
	}

	function projectTransportEndFrame() {
		const project = getProject();
		return Math.max(projectDurationFrames(project), takeCompPromotedEndFrame(project));
	}

	function setLoopRegionInOut() {
		const endFrame = projectTransportEndFrame();
		const startFrame = normalizeTimelineFrame(engine.getPositionFrames(), endFrame);
		if (endFrame <= startFrame) throw createLocalizedError(Error, copy, 'timeSelectionRequired');
		const next = commitLoopRange({ enabled: true, startFrame, endFrame });
		engine.setLoop(next.loop);
		return next.loop;
	}

	function toggleSelectionFollowsLoop() {
		state.selectionFollowsLoop = !state.selectionFollowsLoop;
		void persistSetting(productSettingKey('selection-follows-loop'), state.selectionFollowsLoop);
		if (state.selectionFollowsLoop && getProject()?.loop?.enabled) setSelectionToLoopRegion();
		else publishDocumentSnapshot();
		return state.selectionFollowsLoop;
	}

	function commitLoopRange(range: Readonly<{ readonly enabled: boolean; readonly startFrame: number; readonly endFrame: number }>) {
		const loopCommand: TransportLoopCommand = { type: 'loop/set', ...range };
		if (!range.enabled || !state.selectionFollowsLoop) return commit(loopCommand, {}, { skipPlaybackEngine: true });
		const project = requireProject();
		const selection: Partial<TransportSelection> = project.selection ?? {};
		return commit({
			type: 'batch',
			commands: [loopCommand, {
				type: 'selection/set',
				startFrame: range.startFrame,
				endFrame: range.endFrame,
				...(hasCoreEditingProjectAuthority(project) ? {
					trackIds: selection.trackIds || [],
					clipIds: selection.clipIds || [],
					...(selection.annotationIds?.length ? { annotationIds: [] } : {}),
					frequencyRange: selection.frequencyRange || null,
				} : {}),
			}],
		}, {}, { skipPlaybackEngine: true });
	}

	function toggleMetronome() {
		state.metronomeEnabled = !state.metronomeEnabled;
		void persistSetting(productSettingKey('transport-metronome'), state.metronomeEnabled);
		syncMetronome();
		publishDocumentSnapshot();
		return state.metronomeEnabled;
	}

	function syncMetronome() {
		const recordingAnchor = state.transportState === 'recording' ? state.metronomeAnchor : null;
		stopMetronome();
		state.metronomeAnchor = recordingAnchor;
		if ((!state.metronomeEnabled && state.transportState !== 'recording') || !['playing', 'recording'].includes(state.transportState)) return;
		void runMetronomeScheduler();
	}

	function metronomeRunning() {
		return Boolean(state.metronomeEnabled)
			&& ['playing', 'recording'].includes(state.transportState)
			&& !state.disposed;
	}

	/**
	 * Queue every pulse that falls inside a short lookahead on the audio clock, then wake
	 * again on a fixed tick. The timer only decides when to look ahead; the audio clock
	 * alone decides when a click sounds, so timer jitter cannot move a beat.
	 *
	 * Scheduling one pulse per wake-up and re-deriving the next from the live playhead made
	 * the click pattern a-rhythmic: a timer that fired late read a playhead already past
	 * the next pulse and dropped it, and one that fired early re-queued the pulse it had
	 * just scheduled. Nothing carried a cursor between wake-ups, so the error never
	 * corrected.
	 */
	async function runMetronomeScheduler(generation = metronomeSchedulerGeneration) {
		if (!metronomeClockIsCurrent(generation)) return;
		try {
			const context = await engine.getAudioContext?.({ resume: false });
			// A test or headless context may lack the oscillator API; the guard is runtime, not type.
			if (metronomeClockIsCurrent(generation)
				&& typeof context?.createOscillator === 'function' && typeof context?.createGain === 'function' && context.destination) {
				scheduleMetronomeWindow(context);
			}
		} catch {
			// A missing oscillator API must not interrupt transport or recording.
		}
		if (!metronomeSchedulerIsCurrent(generation)) return;
		const timer = globalThis.setTimeout(() => {
			if (state.metronomeTimer === timer) state.metronomeTimer = 0;
			void runMetronomeScheduler(generation);
		}, METRONOME_TICK_MS);
		state.metronomeTimer = timer;
		(timer as unknown as { unref?: () => void }).unref?.();
	}

	function metronomeSchedulerIsCurrent(generation: number) {
		return generation === metronomeSchedulerGeneration && metronomeRunning();
	}
	function metronomeClockIsCurrent(generation: number) {
		return generation === metronomeSchedulerGeneration && !state.disposed
			&& (metronomeRunning() || state.transportState === 'recording');
	}

	function scheduleMetronomeWindow(context: EngineAudioContext) {
		const project = getProject();
		const sampleRate = projectSampleRate();
		const playback = state.transportState === 'playing' ? engine.getState() : null;
		const playbackRate = playback?.playbackRate ?? state.recordingTransportRate ?? 1;
		const framesPerSecond = sampleRate * playbackRate;
		if (!Number.isFinite(framesPerSecond) || framesPerSecond <= 0) return;
		const scheduleAt = (positionFrame: number) => calculateAudioEditorMetronomeSchedule({
			bpm: project?.tempo?.bpm, tempoMap: project?.tempoMap, signatureMap: project?.signatureMap,
			timeSignature: project?.tempo?.timeSignature, sampleRate, positionFrame, playbackRate,
		});
		const segments = playback?.cutPreview ? engine.getCutPreviewSegments?.() : null;
		if (segments) {
			if (!state.metronomeEnabled) return;
			const plan = cutMetronome.plan(segments, sampleRate, context.currentTime, METRONOME_LOOKAHEAD_SECONDS, scheduleAt);
			if (plan.changed) stopPendingMetronomeClicks(state);
			const last = segments.at(-1);
			const endTime = last && last.contextStartTime + (last.endFrame - last.startFrame) / sampleRate;
			for (const pulse of plan.pulses) emitMetronomeClick(context, engine.getPlaybackDestination?.() ?? context.destination, state, pulse.when, pulse.accent, endTime);
			return;
		}
		if (cutMetronome.reset()) stopPendingMetronomeClicks(state);
		let position = Math.max(0, engine.getPositionFrames());
		const playbackStartTime = engine.getPlaybackAudibleStartTime?.() ?? null;
		let audibleStartTime = playbackStartTime !== null && Number.isFinite(playbackStartTime)
			? playbackStartTime : null;
		const loop = playback && (playback.loop?.enabled ?? project?.loop?.enabled) && project?.loop && project.loop.endFrame > project.loop.startFrame
			? project.loop : null;
		let anchor = state.metronomeAnchor;
		if (!playback && anchor) {
			// Capture owns a continuous audio clock after backing playback ends.
			position = anchor.frame + Math.max(0, context.currentTime - anchor.contextTime) * framesPerSecond;
			audibleStartTime = anchor.audibleStartTime;
		}
		// The cursor is only meaningful while the playhead keeps advancing from where it
		// was anchored, so a seek, a rate change, or a fresh start re-anchors it.
		const expectedFrame = anchor
			? anchor.frame + (context.currentTime - anchor.contextTime) * framesPerSecond
			: 0;
		const expectedPosition = loop
			? wrappedMetronomeFrame(expectedFrame, loop.startFrame, loop.endFrame) : expectedFrame;
		const distance = Math.abs(position - expectedPosition);
		const drift = loop && position >= loop.startFrame && position < loop.endFrame
			? Math.min(distance, loop.endFrame - loop.startFrame - distance) : distance;
		if (!anchor || anchor.playbackRate !== playbackRate
			|| anchor.audibleStartTime !== audibleStartTime
			|| anchor.loopStartFrame !== (loop?.startFrame ?? null)
			|| anchor.loopEndFrame !== (loop?.endFrame ?? null)
			|| drift > METRONOME_RESYNC_SECONDS * framesPerSecond) {
			if (anchor) {
				stopPendingMetronomeClicks(state);
			}
			anchor = { contextTime: Math.max(context.currentTime, audibleStartTime ?? context.currentTime),
				frame: position, cursorFrame: position, playbackRate, audibleStartTime,
				loopStartFrame: loop?.startFrame ?? null, loopEndFrame: loop?.endFrame ?? null };
			state.metronomeAnchor = anchor;
		}
		if (!state.metronomeEnabled) return;
		anchor.cursorFrame = Math.max(anchor.cursorFrame, position);
		const horizonFrame = anchor.frame
			+ (context.currentTime + METRONOME_LOOKAHEAD_SECONDS - anchor.contextTime) * framesPerSecond;
		const terminalTime = !loop && playback?.playbackEndFrame != null && playback.playbackStartFrame != null && audibleStartTime !== null
			? audibleStartTime + (playback.playbackEndFrame - playback.playbackStartFrame) / framesPerSecond : undefined;
		for (let queued = 0; queued < METRONOME_MAXIMUM_PULSES_PER_TICK; queued += 1) {
			const cursorFrame = Math.max(0, Math.round(anchor.cursorFrame));
			const timelineFrame = loop
				? wrappedMetronomeFrame(cursorFrame, loop.startFrame, loop.endFrame) : cursorFrame;
			let pulse = scheduleAt(timelineFrame);
			const timelinePulseFrame = Math.round(timelineFrame + pulse.delaySeconds * framesPerSecond);
			let pulseFrame = cursorFrame + timelinePulseFrame - timelineFrame;
			if (loop && timelinePulseFrame >= loop.endFrame) {
				pulse = scheduleAt(loop.startFrame);
				const firstPulseFrame = Math.round(loop.startFrame + pulse.delaySeconds * framesPerSecond);
				if (firstPulseFrame >= loop.endFrame) return;
				pulseFrame = Math.round(cursorFrame + loop.endFrame - timelineFrame + firstPulseFrame - loop.startFrame);
			}
			if (pulseFrame > horizonFrame) return;
			if (!loop && playback?.playbackEndFrame != null && pulseFrame >= playback.playbackEndFrame) return;
			const when = anchor.contextTime + (pulseFrame - anchor.frame) / framesPerSecond;
			// A pulse already behind the audio clock cannot be sounded, but the cursor still
			// has to step past it so the window keeps moving forward.
			if (when >= context.currentTime) {
				emitMetronomeClick(context, engine.getPlaybackDestination?.() ?? context.destination, state, when, pulse.accent ?? (pulse.beatIndex % 4 === 0 ? 'bar' : 'beat'), terminalTime);
			}
			anchor.cursorFrame = pulseFrame + 1;
		}
	}

	function wrappedMetronomeFrame(frame: number, startFrame: number, endFrame: number) {
		const length = endFrame - startFrame;
		return startFrame + ((frame - startFrame) % length + length) % length;
	}

	function stopMetronome() {
		cutMetronome.reset();
		metronomeSchedulerGeneration += 1;
		globalThis.clearTimeout(state.metronomeTimer);
		state.metronomeTimer = 0;
		state.metronomeAnchor = null;
		stopPendingMetronomeClicks(state);
	}

	function normalizeTimelineFrame(value: unknown, endFrame?: number) {
		const project = getProject();
		const maximum = endFrame ?? (project ? projectDurationFrames(project) : 0);
		const frame = Number(value);
		if (!Number.isFinite(frame)) throw createLocalizedError(TypeError, copy, 'timelineFramesFinite');
		return Math.max(0, Math.min(maximum, Math.round(frame)));
	}

	function normalizePlaybackFrame(value: unknown) {
		const project = getProject();
		const maximum = project ? editorTimelineDurationFrames(project, projectSampleRate()) : 0;
		const frame = Number(value);
		if (!Number.isFinite(frame)) throw createLocalizedError(TypeError, copy, 'timelineFramesFinite');
		return Math.max(0, Math.min(maximum, Math.round(frame)));
	}

	function projectSampleRate() {
		const sampleRate = getProject()?.sampleRate;
		return sampleRate !== undefined && Number.isSafeInteger(sampleRate) && sampleRate > 0
			? sampleRate
			: AUDIO_EDITOR_SAMPLE_RATE;
	}
	return Object.freeze({
		handleScrub: scrubbing.request, endScrub: scrubbing.end,
		setPlayAtSpeedRate,
		cancelPlayAtSpeedPreparation,
		retireTimelinePlayback,
		handlePlayAtSpeed,
		handleTransport,
		clearLoopRegion,
		setLoopRegionToSelection,
		setLoopRegion,
		setSelectionToLoopRegion,
		setLoopRegionInOut,
		toggleSelectionFollowsLoop,
		commitLoopRange,
		toggleMetronome,
		syncMetronome,
		runMetronomeScheduler,
		stopMetronome,
		normalizeTimelineFrame,
		normalizePlaybackFrame,
		projectSampleRate,
	});
}

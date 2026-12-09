/* SPDX-License-Identifier: AGPL-3.0-only */

import { isCurrentAssertion } from '../../shared/lifecycle.ts';
import type { CommandObject } from '../../../commands/protocol.ts'; import { createLocalizedError, setLocalizedStatus } from '../../../../i18n/presentation-message.ts';
import type { RenderedAudio } from '../../../rendered-audio-channels.ts';
import { hasCoreEditingProjectAuthority, isActiveAudioEditorProjectSchema } from '../../../project-schema-version.ts';
import { resolveSelectionRange } from '../../../selection-range.ts';
import { AUDIO_EDITOR_MIN_PIXELS_PER_SECOND } from '../../../timeline-zoom-limits.ts';
import { createClipSelectionNavigationService } from './clip-selection-navigation-service.ts';
import { selectedTrackContentRange } from './selected-track-content-range.ts';
import { createSelectionBoundaryAdjustmentService } from './selection-boundary-adjustment-service.ts';
import { renderZeroCrossingEdges } from './zero-crossing-edge-windows.ts';
import type {
	SelectionViewClipOptions,
	SelectionViewProject,
	SelectionViewSelectionCommand,
	SelectionViewSelectionDetails,
	SelectionViewServiceRuntime,
	SelectionViewSnapOverrides,
} from './selection-view-service-types.d.ts';

export type * from './selection-view-service-types.d.ts';

type SelectionViewBooleanPreferenceKey =
	| 'showRms'
	| 'showVerticalRulers'
	| 'scrollViewToPlayhead'
	| 'pinnedPlayhead'
	| 'playbackOnRulerClick';

export function createSelectionViewService<
	Project extends SelectionViewProject,
	Rendered extends RenderedAudio,
>(runtime: SelectionViewServiceRuntime<Project, Rendered>) {
	const {
		DEFAULT_PIXELS_PER_SECOND, MAX_PIXELS_PER_SECOND,
		activeSelection, collectRelatedClipIds,
		commit, copy, editorTimelineDurationFrames, engine, findClip, findClipTrack,
		findTrack, getProject, handleError,
		normalizeTimelineFrame, persistSetting, productSettingKey, projectDurationFrames,
		projectSampleRate, publishDocumentSnapshot, publishProjectState,
		resetRoutedInputMeter, setStatus, snapAudioEditorFrameWithProject, state,
		synchronizeAutomaticSampleEditMode, synchronizeMicrophoneMeterTarget,
		updatePlayhead, updateSelection,
	} = runtime;
	const clipNavigation = createClipSelectionNavigationService({
		state,
		getProject,
		updateSelection,
		collectRelatedClipIds,
		seek: seekSelectionPlayhead,
	});
	const boundaryAdjustment = createSelectionBoundaryAdjustmentService({
		getProject, getPlayheadFrame: () => engine.getPositionFrames(),
		projectSampleRate, projectDurationFrames, state, adjustSelection,
	});
	let zeroCrossingGeneration = 0;

	function seekSelectionPlayhead(frame: number): void {
		if (state.recordingStarting || state.recordingAdmissionPending || state.timedRecordingPreparing || state.timedRecording || state.recorder) return;
		engine.seek(frame);
	}

	function selectTrack(trackId: string | null) {
		if (state.selectedLabels?.length) state.selectedLabels = [];
		const project = getProject();
		if (trackId != null && (!project || !findTrack(project, trackId))) {
			throw createLocalizedError(Error, copy, 'audioTrackNotFound');
		}
		const changed = state.selectedTrackId !== (trackId || null);
		state.selectedTrackId = trackId || null;
		state.selectedClipId = null;
		state.selectedAnnotationId = null;
		if (changed) resetRoutedInputMeter();
		synchronizeMicrophoneMeterTarget();
		if (!project || !clearDurableAnnotationSelection(project)) publishProjectState();
	}

	function expandSelectedClipIds(project: Project, rawClipIds: readonly string[]) {
		return collectRelatedClipIds(project, rawClipIds || []);
	}

	function selectClip(clipId: string | null, options: SelectionViewClipOptions = {}) {
		if (state.selectedLabels?.length) state.selectedLabels = [];
		const project = getProject();
		if (clipId == null) {
			state.selectedClipId = null;
			state.selectedAnnotationId = null;
			if (project && hasCoreEditingProjectAuthority(project) && (
				project.selection?.clipIds?.length
				|| (hasActiveTimelineAnnotations(project) && project.selection?.annotationIds?.length)
			)) {
				const selection = project.selection;
				return updateSelection({
					type: 'selection/set',
					startFrame: selection.startFrame,
					endFrame: selection.endFrame,
					trackIds: [],
					clipIds: [],
					...clearedAnnotationSelectionDetails(project),
					frequencyRange: selection.frequencyRange || null,
				});
			}
			publishProjectState();
			return null;
		}
		if (!project) throw createLocalizedError(Error, copy, 'audioClipNotFound');
		const owners = runtime.getClipOwners?.(project);
		const ownerOf = owners ? (id: string) => owners.get(id) : (id: string) => findClipTrack(project, id);
		const clip = findClip(project, clipId);
		const track = clip ? ownerOf(clip.id) : null;
		if (!clip || !track) throw createLocalizedError(Error, copy, 'audioClipNotFound');
		state.selectedAnnotationId = null;
		if (!hasCoreEditingProjectAuthority(project)) {
			state.selectedTrackId = track.id;
			state.selectedClipId = clip.id;
			synchronizeMicrophoneMeterTarget();
			publishProjectState();
			return clip.id;
		}

		const currentClipIds = project.selection?.clipIds || [];
		let clipIds: readonly string[];
		if (options.allOnTrack) clipIds = track.clipIds ?? [clip.id];
		else if (options.toggle) {
			const toggledClipIds = new Set(expandSelectedClipIds(project, [clip.id]));
			clipIds = currentClipIds.includes(clip.id)
				? currentClipIds.filter((selectedId) => !toggledClipIds.has(selectedId))
				: [...currentClipIds, ...toggledClipIds];
		} else if (options.additive) {
			clipIds = currentClipIds.includes(clip.id) ? currentClipIds : [...currentClipIds, clip.id];
		} else clipIds = [clip.id];
		const nextClipIds = expandSelectedClipIds(project, clipIds);
		const trackIds = [...new Set(nextClipIds.flatMap((selectedId) => {
			const selectedTrack = ownerOf(selectedId);
			return selectedTrack ? [selectedTrack.id] : [];
		}))];
		const activeClipId = nextClipIds.includes(clip.id) ? clip.id : nextClipIds.at(-1) || null;
		const activeTrack = activeClipId ? ownerOf(activeClipId) : null;
		state.selectedTrackId = activeTrack?.id || null;
		state.selectedClipId = activeClipId;
		updateSelection({
			type: 'selection/set',
			startFrame: 0,
			endFrame: 0,
			trackIds,
			clipIds: nextClipIds,
			...clearedAnnotationSelectionDetails(project),
			frequencyRange: null,
		});
		return activeClipId;
	}

	function setSelection(
		startFrame: unknown,
		endFrame: unknown,
		details: SelectionViewSelectionDetails = {},
	) {
		const project = getProject();
		if (!project) throw createLocalizedError(Error, copy, 'v2Required');
		return applySelectionRange(project, startFrame, endFrame, details, true);
	}

	function adjustSelection(
		startFrame: number, endFrame: number, details: SelectionViewSelectionDetails = {},
		options: Readonly<{ snap?: boolean }> = {},
	) {
		const project = getProject();
		if (!project) throw createLocalizedError(Error, copy, 'v2Required');
		const next = applySelectionRange(project, startFrame, endFrame, details, options.snap !== false, false);
		boundaryAdjustment.rememberAdjustedSelection(next.selection);
		return next;
	}

	/**
	 * Select an exact frame range, unsnapped.
	 *
	 * A macro asking for one second means one second. Running its endpoints
	 * through the snap grid would silently move them, and the reader's own snap
	 * preference is not part of what the macro says.
	 */
	function setExactSelection(
		startFrame: unknown,
		endFrame: unknown,
		details: SelectionViewSelectionDetails = {},
		options: Readonly<{ nativeTime?: boolean }> = {},
	) {
		const project = getProject();
		if (!project) throw createLocalizedError(Error, copy, 'v2Required');
		if (options.nativeTime && ![startFrame, endFrame].every(frame => typeof frame === 'number' && Number.isSafeInteger(frame) && frame >= 0)) throw createLocalizedError(RangeError, copy, 'invalidFrameValue', undefined, { fallback: 'Invalid frame value.' });
		return applySelectionRange(project, startFrame, endFrame, details, false, true, options.nativeTime === true);
	}

	/**
	 * Carry the playhead to the start of a new time selection, so pressing play
	 * plays the selection from its beginning.
	 *
	 * Only a range does this: clearing the selection collapses it onto frame zero
	 * and must leave the playhead where the click that cleared it put it. Nor does
	 * a transport already running move — a selection drawn or a macro run during
	 * playback would otherwise restart it somewhere else.
	 */
	function carryPlayheadToSelectionStart(startFrame: number, endFrame: number) {
		if (endFrame <= startFrame) return;
		if (engine.getState().state === 'playing') return;
		seekSelectionPlayhead(startFrame);
	}

	function applySelectionRange(
		project: Project,
		startFrame: unknown,
		endFrame: unknown,
		details: SelectionViewSelectionDetails,
		snap: boolean,
		carryPlayhead = true,
		nativeTime = false,
	) {
		if (!Number.isFinite(Number(startFrame)) || !Number.isFinite(Number(endFrame))) {
			throw createLocalizedError(TypeError, copy, 'selectionFramesFinite');
		}
		const maximumFrame = nativeTime ? Number.MAX_SAFE_INTEGER : project.tracks.length
			? editorTimelineDurationFrames(project, projectSampleRate())
			: projectDurationFrames(project);
		const clampSelectionFrame = (value: unknown) => Math.max(0, Math.min(maximumFrame, Math.round(Number(value))));
		const place = (value: unknown) => snap
			? snapTimelineFrame(clampSelectionFrame(value), { maximumFrame })
			: clampSelectionFrame(value);
		const start = place(Math.min(Number(startFrame), Number(endFrame)));
		const end = place(Math.max(Number(startFrame), Number(endFrame)));
		state.selectedClipId = null;
		state.selectedAnnotationId = null;
		const command: SelectionViewSelectionCommand = {
			type: 'selection/set',
			startFrame: start,
			endFrame: end,
			...(Object.keys(details).length ? { ...details, clipIds: details.clipIds ?? [] } : {}),
			...clearedAnnotationSelectionDetails(project),
		};
		const next = updateSelection(command);
		if (carryPlayhead) carryPlayheadToSelectionStart(start, end);
		return next;
	}

	function clearDurableAnnotationSelection(project: Project) {
		if (!hasActiveTimelineAnnotations(project) || !project.selection?.annotationIds?.length) return false;
		const selection = project.selection;
		updateSelection({
			type: 'selection/set', startFrame: selection.startFrame, endFrame: selection.endFrame,
			trackIds: selection.trackIds || [], clipIds: selection.clipIds || [], annotationIds: [],
			frequencyRange: selection.frequencyRange || null,
		});
		return true;
	}

	function clearedAnnotationSelectionDetails(
		project: Project,
	): Partial<Pick<SelectionViewSelectionCommand, 'annotationIds'>> {
		return hasActiveTimelineAnnotations(project) && project.selection?.annotationIds?.length ? { annotationIds: [] } : {};
	}

	/**
	 * Audacity's own `Select All`: the whole project's time range *and* every
	 * track (`DoSelectTimeAndTracks(project, true, true)`). The track-only
	 * variant below is a separate upstream command, `SelAllTracks`, and the two
	 * are not interchangeable — a macro opening with `SelectAll` hands the steps
	 * after it the whole project, not whatever range happened to be selected.
	 *
	 * The range ends at the content, not at the timeline's visible extent, which
	 * deliberately runs past it so there is somewhere to drag to.
	 */
	function selectAll(options: Readonly<{ nativeRegion?: boolean }> = {}) {
		const project = getProject();
		if (!project) return null;
		const trackIds = project.tracks.map((track) => track.id);
		const content = selectedTrackContentRange(project, trackIds, () => 0, { nativeAll: options.nativeRegion === true });
		const startFrame = options.nativeRegion ? content?.startFrame ?? 0 : 0;
		const endFrame = options.nativeRegion ? content?.endFrame ?? 0 : Math.max(projectDurationFrames(project), content?.endFrame ?? 0);
		const next = applySelectionRange(project, startFrame, endFrame, { trackIds }, false);
		if (!state.selectedTrackId && trackIds.length) {
			state.selectedTrackId = trackIds[0];
			synchronizeMicrophoneMeterTarget();
		}
		return next.selection;
	}

	function selectAllTracks(options: Readonly<{ nativeTime?: boolean }> = {}) {
		const project = getProject();
		if (!project) return null;
		const selection = resolveSelectionRange(project, { selectedClipId: state.selectedClipId })
			|| project.selection || { startFrame: 0, endFrame: 0 };
		const trackIds = project.tracks.map((track) => track.id);
		// Widening the selection's track scope leaves its time range exactly as it
		// was, so it is not a new time selection and does not move the playhead.
		const next = applySelectionRange(
			project, selection.startFrame, selection.endFrame, { trackIds, frequencyRange: project.selection?.frequencyRange ?? null }, false, false, options.nativeTime === true,
		);
		if (!state.selectedTrackId && trackIds.length) {
			state.selectedTrackId = trackIds[0];
			synchronizeMicrophoneMeterTarget();
		}
		return next.selection;
	}

	/**
	 * These commands read the playhead to place one endpoint of the selection, so
	 * the selection they make must not then move it: the next such command would
	 * measure from an anchor its predecessor had already shifted.
	 */
	function setPlayheadAnchoredSelection(
		startFrame: unknown,
		endFrame: unknown,
		project = getProject(),
	) {
		return project ? applySelectionRange(project, startFrame, endFrame, trackRangeSelectionDetails(project), true, false) : null;
	}
	function trackRangeSelectionDetails(project = getProject()): SelectionViewSelectionDetails {
		const trackIds = project?.selection?.trackIds ?? [];
		return {
			trackIds: trackIds.length ? trackIds : state.selectedTrackId ? [state.selectedTrackId] : [],
			frequencyRange: project?.selection?.frequencyRange ?? null,
		};
	}

	function selectLeftOfPlaybackPosition(requestedFrame: unknown = null) {
		return setSelectionBoundaryAtPlayback(true, requestedFrame);
	}

	function selectRightOfPlaybackPosition(requestedFrame: unknown = null) {
		return setSelectionBoundaryAtPlayback(false, requestedFrame);
	}

	// Audacity 3 sets the named endpoint exactly, collapsing when it crosses the
	// other boundary. Read point cursors too: activeSelection() only returns ranges.
	function setSelectionBoundaryAtPlayback(left: boolean, requestedFrame: unknown) {
		const project = getProject();
		if (!project) return null;
		// applySelectionRange clamps to the full timeline, including unflattened takes.
		const frame = Number(requestedFrame ?? engine.getPositionFrames());
		const { startFrame = frame, endFrame = frame, trackIds = [], frequencyRange = null } = project.selection ?? {};
		return applySelectionRange(project,
			left ? frame : Math.min(startFrame, frame), left ? Math.max(endFrame, frame) : frame,
			{ trackIds, frequencyRange }, false, false).selection;
	}

	function selectTrackStartToCursor() {
		const range = selectedTracksTimeRange();
		return setPlayheadAnchoredSelection(
			range?.startFrame ?? 0, normalizeTimelineFrame(engine.getPositionFrames()),
		)?.selection ?? null;
	}

	function selectCursorToTrackEnd() {
		const range = selectedTracksTimeRange();
		const playbackFrame = normalizeTimelineFrame(engine.getPositionFrames());
		return range
			? setPlayheadAnchoredSelection(playbackFrame, range.endFrame)?.selection ?? null
			: null;
	}

	function selectTrackStartToEnd() {
		const range = selectedTracksTimeRange();
		if (!range) return null;
		return setExactSelection(range.startFrame, range.endFrame, trackRangeSelectionDetails()).selection;
	}

	function selectedTracksTimeRange() {
		const project = getProject();
		if (!project) return null;
		const requestedIds = project.selection?.trackIds?.length
			? project.selection.trackIds
			: state.selectedTrackId ? [state.selectedTrackId] : [];
		return selectedTrackContentRange(project, requestedIds,
			() => editorTimelineDurationFrames(project, projectSampleRate()));
	}

	function persistBooleanPreference(stateKey: SelectionViewBooleanPreferenceKey, settingKey: string) {
		state[stateKey] = !state[stateKey];
		void persistSetting(productSettingKey(settingKey), state[stateKey]);
		publishDocumentSnapshot();
		return state[stateKey];
	}

	function toggleRmsWaveform() {
		return persistBooleanPreference('showRms', 'waveform-show-rms');
	}

	function toggleVerticalRulers() {
		return persistBooleanPreference('showVerticalRulers', 'timeline-show-vertical-rulers');
	}

	function toggleScrollViewToPlayhead() {
		return persistPlaybackFollowPreference(
			'scrollViewToPlayhead', 'timeline-update-while-playing',
			'pinnedPlayhead', 'timeline-pinned-playhead',
		);
	}

	function togglePinnedPlayhead() {
		return persistPlaybackFollowPreference(
			'pinnedPlayhead', 'timeline-pinned-playhead',
			'scrollViewToPlayhead', 'timeline-update-while-playing',
		);
	}

	function persistPlaybackFollowPreference(
		stateKey: 'scrollViewToPlayhead' | 'pinnedPlayhead',
		settingKey: string,
		exclusiveStateKey: 'scrollViewToPlayhead' | 'pinnedPlayhead',
		exclusiveSettingKey: string,
	) {
		state[stateKey] = !state[stateKey];
		void persistSetting(productSettingKey(settingKey), state[stateKey]);
		if (state[stateKey] && state[exclusiveStateKey]) {
			state[exclusiveStateKey] = false;
			void persistSetting(productSettingKey(exclusiveSettingKey), false);
		}
		publishDocumentSnapshot();
		return state[stateKey];
	}

	function toggleRulerPlayback() {
		return persistBooleanPreference('playbackOnRulerClick', 'timeline-ruler-playback');
	}

	async function selectAtZeroCrossings() {
		// Selected clips are a selection: the snap takes the range they span and
		// leaves a drawn time range on the boundaries it found, so either way of
		// selecting audio ends with edges that sit on zero crossings.
		const projectAtStart = getProject();
		const selection = resolveSelectionRange(projectAtStart, { selectedClipId: state.selectedClipId });
		if (!projectAtStart || !selection || state.analysisProcessing) return null;
		const requestedTrackIds = selection.trackIds?.length
			? selection.trackIds : state.selectedTrackId ? [state.selectedTrackId] : [];
		const audioTrackIds = [...new Set(requestedTrackIds)].filter((trackId) => (
			findTrack(projectAtStart, trackId)?.type === 'audio'
		));
		if (!audioTrackIds.length) return null;
		const generation = ++zeroCrossingGeneration;
		const projectToken = runtime.captureProject?.();
		const radius = Math.max(1, Math.round(projectSampleRate() * 0.01));
		// Each candidate needs its predecessor to detect a sign change. The
		// render end is exclusive, even though the search radius is inclusive.
		const renderStart = Math.max(0, selection.startFrame - radius - 1);
		const renderEnd = Math.min(projectDurationFrames(projectAtStart), selection.endFrame + radius + 1);
		if (renderEnd <= renderStart) return null;
		state.analysisProcessing = true;
		publishDocumentSnapshot();
		try {
			const snapped = await renderZeroCrossingEdges(runtime, projectAtStart, audioTrackIds, selection, radius,
				{ startFrame: renderStart, endFrame: renderEnd });
			if (!snapped || getProject() !== projectAtStart) return null;
			const { startFrame, endFrame } = snapped;
			const next = commit({
				type: 'selection/set',
				startFrame: Math.min(startFrame, endFrame),
				endFrame: Math.max(startFrame, endFrame),
				frequencyRange: projectAtStart.selection.frequencyRange ?? null,
				// A clip selection becomes the time selection it described, on
				// the tracks those clips sat on: the snapped edges are a range,
				// and leaving the clip identifiers behind would claim both.
				...(activeSelection() ? {} : { trackIds: selection.trackIds ?? [], clipIds: [] }),
			});
			setLocalizedStatus(setStatus, copy, "zeroCrossingsAligned", undefined, 'success');
			return next.selection;
		} catch (error) {
			if (generation === zeroCrossingGeneration && getProject() === projectAtStart) handleError(error);
			return null;
		} finally {
			if (generation === zeroCrossingGeneration
				&& getProject()?.id === projectAtStart.id
				&& (!projectToken || isCurrentAssertion(() => runtime.assertProject?.(projectToken)))) {
				state.analysisProcessing = false;
				publishDocumentSnapshot();
			}
		}
	}

	function setSnapSettings(settings: CommandObject = {}) {
		const project = getProject();
		if (!project || !hasCoreEditingProjectAuthority(project)) throw createLocalizedError(Error, copy, 'v2Required');
		return commit({ type: 'snap/set', settings });
	}

	function snapTimelineFrame(value: unknown, overrides: SelectionViewSnapOverrides = {}) {
		const project = getProject();
		const frame = Number(value);
		if (!Number.isFinite(frame)) throw createLocalizedError(TypeError, copy, 'timelineFramesFinite');
		const rounded = Math.round(frame);
		if (!project || !hasCoreEditingProjectAuthority(project)) return Math.max(0, rounded);
		return snapAudioEditorFrameWithProject(rounded, project, { minimumFrame: 0, ...overrides });
	}

	function setZoom(
		pixelsPerSecond: unknown,
		options: Readonly<{ allowBelowProjectFit?: boolean }> = { allowBelowProjectFit: true },
	) {
		const project = getProject();
		if (!project) return state.pixelsPerSecond;
		const durationSeconds = editorTimelineDurationFrames(project, projectSampleRate()) / projectSampleRate();
		const minimum = options.allowBelowProjectFit === true
			? AUDIO_EDITOR_MIN_PIXELS_PER_SECOND
			: state.timelineViewportWidth > 0 ? state.timelineViewportWidth / durationSeconds : 1;
		state.allowBelowProjectFitZoom = options.allowBelowProjectFit === true;
		state.pixelsPerSecond = Math.max(
			minimum,
			Math.min(MAX_PIXELS_PER_SECOND, Number(pixelsPerSecond) || DEFAULT_PIXELS_PER_SECOND),
		);
		synchronizeAutomaticSampleEditMode();
		updatePlayhead(engine.getPositionFrames());
		publishDocumentSnapshot();
		return state.pixelsPerSecond;
	}

	return Object.freeze({
		clipNavigation,
		boundaryAdjustment,
		adjustSelection,
		selectAll,
		selectAllTracks,
		selectAtZeroCrossings,
		selectClip,
		selectCursorToTrackEnd,
		selectLeftOfPlaybackPosition,
		selectRightOfPlaybackPosition,
		selectTrack,
		selectTrackStartToCursor,
		selectTrackStartToEnd,
		selectedTracksTimeRange,
		setSelection,
		setSnapSettings,
		setZoom,
		setExactSelection,
		snapTimelineFrame,
		togglePinnedPlayhead,
		toggleRmsWaveform,
		toggleRulerPlayback,
		toggleScrollViewToPlayhead,
		toggleVerticalRulers,
	});
}

function hasActiveTimelineAnnotations(project: SelectionViewProject): boolean {
	return isActiveAudioEditorProjectSchema(project)
		&& Array.isArray(project.timelineAnnotations);
}

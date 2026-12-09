/* SPDX-License-Identifier: AGPL-3.0-only */

import type { EngineParametricEqPreview } from '../../engine/public-api.ts';
import type { EditorActionRuntime } from './action-facade-runtime.ts';
import { prepareFrozenTrackEditCommand } from '../shared/frozen-track-edit-command.ts'; import { admitRackEffectActivation } from '../../rack-effect-channel-width.ts';
import { snapshotInertEditorCommand } from '../../commands/editor-command-snapshot.ts';
import type { AudioEditorCommandPayloads } from '../../commands/protocol.ts';
import { assertEditorActionRuntime } from './action-facade-runtime.ts';
import {
	createRecordingActionFacade,
	createRecordingPreferenceActionFacade,
} from '../recording/recording-action-facade.ts';
import { createClipSpreadsheetAction } from './internal/clip-spreadsheet-action.ts';
import { createDeferredTranscriptEditingActions } from './transcript-editing-actions.ts';
import { createAuditionOutputActions } from './internal/audition-output-actions.ts';
import { createMidiActionGroup } from './midi-action-group.ts';
import { createInterchangeFileImport } from './internal/interchange-file-import.ts';
import { createMidiPendingAnalysisActions, createMidiPendingSnapshotAdmission } from './internal/midi-controller-port.ts';
import { createMixerParameterActions } from './internal/mixer-parameter-actions.ts';
import { createProjectOwnedFeatureActionFacades } from './internal/project-owned-feature-action-facades.ts';
import { createTimelineAnnotationActionFacade } from '../document/timeline-annotation-action-facade.ts';
import { createRecordingNotesActionFacade } from '../document/recording-notes-action-facade.ts';
import { createSessionSnapshotActionFacade } from '../document/session-snapshot-action-facade.ts';
import { createTrackPlaylistActionFacade } from '../track-audio/track-playlist-action-facade.ts';
import { createVideoActionGroup } from '../clip-video/video-action-group.ts';
import { snapshotProductActionExtensions } from './internal/product-action-extensions.ts';
import { createExportActionGroup } from '../export/export-action-group.ts';
import { createProjectMediaActionGroup } from '../document/project-media-action-group.ts';
import {
	createPreferenceActionGroup,
} from '../preferences/preference-action-group.ts';
import { createStoredProjectOpenActions } from '../document/stored-project-open-actions.ts';
import { createCrossProductHandoffActionFacade } from '../document/cross-product-handoff-action-facade.ts';
import {
	createEffectMacroActions,
	createEffectPresetActions,
} from '../effects/effect-library-action-groups.ts';

export type { EditorActionRuntime } from './action-facade-runtime.ts';

export function createGroupedEditorActions(scope: EditorActionRuntime) {
	assertEditorActionRuntime(scope);
	const {
	addEffect, addLabelTrack, addTrack, addVideoTrackPair, adjustAllTrackHeights, adjustTrackHeight,
	analysisService, applyAudacityEffectFromController, applySamplePencil,
	applySpectralSelection, beginParametricEqGesture, beginRackEffectGesture, cancelAudacityEffectPreview, cancelSelectedAudacityEffect,
	cancelNyquistEvaluation, cancelParametricEqGesture,
	cancelRackEffectGesture, cancelSampleEdit, capabilities,
	captureRackNoiseProfileFromController, captureSelectedNoiseProfile, claimProjectLock, clearLocalData,
	clearLoopRegion, clearRecentProjects, closeProjectTab, commit, commitParametricEqGesture,
	commitRackEffectGesture, configureDisplayInput, continueLoudnessMeasurement, copy, copyRackEffect, copyEffectStack,
	createStableId, deleteProject, disjoinSelectedClip, dismissAup4CompatibilitySummary, duplicateProject,
	duplicateTrack, engine, framescaperCaptureActions, framescaperWebVcrActions, ffmpeg,
	fileService, findTrack, persistSetting, publishDocumentSnapshot, flushProject, generateSelectionSilence,
	generateSignal, repeatLastGenerator, getClipVisualData, getVisibleClips,
	handleClipAction, handleEdit: handleImmediateEdit, handleExportAction, handlePlayAtSpeed, handleTransport, handleScrub, endScrub,
	pasteClipSpreadsheet, inspectScape, labels, listProjects, makeStereoTrack,
	materializeFreesoundUploadClip, publishBlenderTracks, mixAndRenderTracks, moveClips, moveClipsToNewTrack, moveTrack, newProject,
	normalizePlaybackFrame, openAudacityProject, openAup4, openProject, openScape, openScapeFile, overwriteClips,
	openDawproject, openSesx, openInterchange, saveDawproject, pasteEffectStack, pauseLoudnessMeasurement,
	prepareProjectHandoff,
	prepareAudacityEffectFromController, previewAudacityEffectFromController,
	previewParametricEq, previewRackEffect, product, getProject,
	projectBin, refreshAudioDevices, refreshStorageUsage,
	renameProject,
	renderClipPitchSpeed, reorderTrack, repeatLastAudacityEffect, requestInputAccess, requestStoragePersistence,
	requestFrequencyWaveform, requestWaveformPcmWindow, resampleClip, reinterpretClip, resampleTrack, resetClipPitchSpeed, resetLoudnessMeasurement,
	resizeTrackHeight, fitTrackHeights, runNyquistEvaluation, saveAup3, saveAup4, saveNow, saveScape, saveProjectFile, prepareFileClose,
	selection, sessionTab,
	setAllTracksView, setAudacityControlTrack, setAudacityEffectParamsFromController,
	setAutoFitTrackHeight, setClipTimePitch, setClipsTimePitch, setLoopRegion, setLoopRegionInOut, setStatus,
	setLoopRegionToSelection, setPlayAtSpeedRate, setPreferredInputChannelCount, setRecordingSampleRate,
	setPreferredInputDevice, setSampleEditMode, setSelectionToLoopRegion,
	effectPreviewState, effectSelectionService, setTimelineView, setTimelineViewportWidth,
	setTrackChannelHeightRatio, setTrackDisplayMode,
	setTrackRate, setVisibleTrackHeights, setZoom, smoothSelectedSamples, splitAtFrame,
	splitStereoTrack, state, cleanupDisposableStorage, cleanupDerivativeCache, store,
	stretchClip, swapTrackChannels, switchProject, toggleMetronome, togglePinnedPlayhead, toggleRmsWaveform,
	toggleRulerPlayback, toggleSelectionFollowsLoop, toggleStretchToTempo, toggleScrollViewToPlayhead,
	toggleVerticalRulers, trimClips, updateRackEffect, updateZoom, sequenceTimingService,
	timelineAnnotationService, regularIntervalAnnotationController, trackFolderService, trackStructuralOperations,
	audioWarpService, dialogueAlignmentService, takeCompService, videoNavigationService,
	} = scope;
	const restricted = <Args extends unknown[], Result>(capability: string, action: (...args: Args) => Result) => (...args: Args): Result => {
		if (!capabilities[capability]) {
			throw new RangeError(`${product.name} does not support ${capability}.`);
		}
		return action(...args);
	};
	const effectLibraryScope = scope;
	const storedProjectOpenActions = createStoredProjectOpenActions({
		copy, state, store, sessionTab, switchProject, openProject, publishProjectState: publishDocumentSnapshot,
		onProjectOpenFailure: scope.onProjectOpenFailure, assertActive: scope.assertActive,
		getProjectId: () => getProject()?.id ?? null, hasMissingTimelineSources: scope.hasMissingTimelineSources,
	});
	const yieldProgramPlayhead = <Args extends unknown[], Result>(operation: (...args: Args) => Result) => (...args: Args): Result => {
		if (capabilities.videoCompositing) videoNavigationService.shuttleStop();
		return operation(...args);
	};
	const recordingPreferences = createRecordingPreferenceActionFacade(
		scope,
		restricted,
	);
	const sequenceExtensions = snapshotProductActionExtensions<(...args: unknown[]) => unknown>(scope, 'productSequenceActions', [
		'label', 'setActive', 'stepFrame', 'seekLabel',
	]);
	const macros = createEffectMacroActions(effectLibraryScope, restricted);
	const midi = createMidiActionGroup(scope); scope.midiController?.bind(midi);
	const clipboardSelection = () => JSON.stringify([getProject()?.id, getProject()?.selection,
		state.selectedClipId, state.selectedTrackId, state.selectedLabels]);
	const effectSnapshot = createMidiPendingSnapshotAdmission<NonNullable<ReturnType<typeof getProject>>>({ ...midi, getProject,
		prepareAudio: scope.prepareEffectSnapshotSources,
		captureTarget: () => JSON.stringify([clipboardSelection(), scope.readSourceSelection()]),
		active: () => state.phase !== 'disposing' && state.phase !== 'disposed' });
	const handleEdit: typeof handleImmediateEdit = (action, options) => {
		if (action.startsWith('folder-')) options = { ...options, folderId: options?.folderId ?? trackFolderService.selectedFolderId() ?? undefined };
		if (!midi.hasPendingEdits() || !['copy', 'duplicate', 'labeled-copy', 'labeled-cut', 'labeled-split-cut', 'folder-ripple-cut'].includes(action)
			&& action !== 'cut' && !action.startsWith('cut-')) return handleImmediateEdit(action, options);
		const selection = clipboardSelection();
		return midi.settled().then(() => {
			if (clipboardSelection() !== selection) throw new DOMException('The selection changed before the clipboard edit.', 'AbortError');
			return handleImmediateEdit(action, options);
		}).catch((error: unknown) => {
			if (options?.propagateErrors) throw error;
			scope.handleError(error);
		});
	};
	const afterMidiEdits = <Args extends unknown[], Result>(operation: (...args: Args) => Result) => async (...args: Args): Promise<Awaited<Result>> => {
		const projectId = getProject()?.id;
		if (midi.hasPendingEdits()) await midi.settled();
		if (getProject()?.id !== projectId) throw new Error('The project changed before saving pending MIDI edits.');
		return await operation(...args);
	};
	const prepareClose = afterMidiEdits(prepareFileClose);
	const saveCurrentScape = afterMidiEdits(saveScape);
	const crossProductHandoffActions = createCrossProductHandoffActionFacade({ ...scope, flushProject: afterMidiEdits(flushProject), copy: { get projectSaved() { return copy.projectSaved; }, get projectSaving() { return copy.projectSaving; } } });
	let exportGeneration = 0;
	const handleSettledExport: typeof handleExportAction = (action, settings) => {
		if (action === 'cancel') exportGeneration += 1;
		if (action !== 'start') return handleExportAction(action, settings);
		const request = ++exportGeneration;
		return afterMidiEdits(() => request === exportGeneration ? handleExportAction(action, settings) : undefined)();
	};
	const exportActions = createExportActionGroup({ handleExportAction: handleSettledExport,
		publishBlenderTracks: afterMidiEdits(publishBlenderTracks), state, productName: product.name, getProjectTitle: () => getProject()?.title ?? null, getProject, projectForRuntimeConsumers: scope.projectForRuntimeConsumers, store, fileService, persistSetting, publishDocumentSnapshot, createId: createStableId });
	const actions = Object.freeze({
		midi: midi.actions,
		project: Object.freeze({
			create: (...args: Parameters<typeof newProject>) => newProject(...args),
			open: storedProjectOpenActions.open,
			openRecent: storedProjectOpenActions.openRecent,
			clearRecent: clearRecentProjects,
			openAudacityProject,
			openAup4, openDawproject, openSesx, openInterchange, saveDawproject: afterMidiEdits(saveDawproject),
			openScape,
			openScapeFile,
			inspectScape,
			saveAup3: afterMidiEdits(saveAup3),
			saveAup4: afterMidiEdits(saveAup4),
			saveScape: saveCurrentScape,
			saveAs: saveCurrentScape,
			dismissAup4CompatibilitySummary,
			close: async (id = getProject()?.id, options: Parameters<typeof closeProjectTab>[1] = {}) => { if (options.discard) return closeProjectTab(id, options); if (!await prepareClose(id)) return { closed: false }; return id && sessionTab(id) ? closeProjectTab(id) : { closed: true }; },
			prepareClose,
			openById: storedProjectOpenActions.openById,
			list: afterMidiEdits(listProjects),
			save: afterMidiEdits(saveNow),
			saveFile: afterMidiEdits(saveProjectFile),
			flush: afterMidiEdits(flushProject),
			prepareHandoff: afterMidiEdits(prepareProjectHandoff),
			...crossProductHandoffActions,
			claimLock: claimProjectLock,
			rename: (...args: Parameters<typeof renameProject>) => renameProject(...args),
			duplicate: afterMidiEdits(duplicateProject),
			remove: deleteProject,
			clear: clearLocalData,
			importFiles: createInterchangeFileImport(midi.importFiles, openInterchange),
			cancelTask: () => scope.taskProgress?.cancelActive() ?? false,
			setTempo: (bpm: number) => commit({ type: 'tempo/set', bpm }),
			setTimeSignature: (numerator: number, denominator: number) => commit({ type: 'tempo/set', numerator, denominator }),
			setTempoMapMode: (mode: AudioEditorCommandPayloads['tempo-map/mode-set']['mode']) => commit({ type: 'tempo-map/mode-set', mode }),
			addTempoEvent: (event: Omit<AudioEditorCommandPayloads['tempo-event/add']['event'], 'id'> & { readonly id?: string }) => commit({
				type: 'tempo-event/add',
				event: { ...structuredClone(event), id: event?.id || createStableId('tempo') },
			}),
			updateTempoEvent: (eventId: string, changes: AudioEditorCommandPayloads['tempo-event/update']['changes']) => commit({
				type: 'tempo-event/update', eventId, changes: structuredClone(changes),
			}),
			removeTempoEvent: (eventId: string) => commit({ type: 'tempo-event/remove', eventId }),
			addSignatureEvent: (event: Omit<AudioEditorCommandPayloads['signature-event/add']['event'], 'id'> & { readonly id?: string }) => commit({
				type: 'signature-event/add',
				event: { ...structuredClone(event), id: event?.id || createStableId('signature') },
			}),
			updateSignatureEvent: (eventId: string, changes: AudioEditorCommandPayloads['signature-event/update']['changes']) => commit({
				type: 'signature-event/update', eventId, changes: structuredClone(changes),
			}),
			removeSignatureEvent: (eventId: string) => commit({ type: 'signature-event/remove', eventId }),
			setTimeDisplay: (format: AudioEditorCommandPayloads['time-display/set']['format']) => commit({ type: 'time-display/set', format }),
		}),
		projectBin,
		transcript: createDeferredTranscriptEditingActions(scope),
		video: createVideoActionGroup(scope, restricted),
		edit: Object.freeze({
			folderSelect: () => handleEdit('folder-select'),
			folderSplit: () => handleEdit('folder-split'),
			folderDelete: () => handleEdit('folder-delete'),
			folderRippleCut: () => handleEdit('folder-ripple-cut'),
			folderRippleDelete: () => handleEdit('folder-ripple-delete'),
			folderRippleInsert: () => handleEdit('folder-ripple-insert'),
			execute: handleEdit,
			commit: (...args: Parameters<typeof commit>) => {
				if (!args[0]) return commit(...args);
				const prepared = prepareFrozenTrackEditCommand(getProject(), snapshotInertEditorCommand(args[0]));
				return scope.previewMidiTransfer ? midi.commitTransfer(prepared, scope.previewMidiTransfer, args[1], args[2]) : commit(prepared, args[1], args[2]);
			},
			undo: () => handleEdit('undo'),
			redo: () => handleEdit('redo'),
			copy: () => handleEdit('copy'),
			cut: () => handleEdit('cut'),
			paste: () => handleEdit('paste'),
			pasteOverlap: () => handleEdit('paste-overlap'),
			pasteInsert: () => handleEdit('paste-insert'),
			pasteAllTracksRipple: () => handleEdit('paste-all-tracks-ripple'),
			split: (clipId?: string) => handleEdit('split', { clipId }),
			splitAt: splitAtFrame,
			splitIntoNewTrack: () => handleEdit('split-new-track'),
			join: () => handleEdit('join'),
			disjoin: (options?: Readonly<{ nativeSilence?: boolean }>) => disjoinSelectedClip(options),
			group: () => handleEdit('group'),
			ungroup: () => handleEdit('ungroup'),
			duplicate: () => handleEdit('duplicate'),
			delete: () => handleEdit('delete'),
			rippleDelete: () => handleEdit('ripple-delete'),
			cutLeaveGap: () => handleEdit('cut-leave-gap'),
			cutPerClipRipple: () => handleEdit('cut-per-clip-ripple'),
			cutPerTrackRipple: () => handleEdit('cut-per-track-ripple'),
			cutAllTracksRipple: () => handleEdit('cut-all-tracks-ripple'),
			deleteLeaveGap: () => handleEdit('delete-leave-gap'),
			deletePerClipRipple: () => handleEdit('delete-per-clip-ripple'),
			deletePerTrackRipple: () => handleEdit('delete-per-track-ripple'),
			deleteAllTracksRipple: () => handleEdit('delete-all-tracks-ripple'),
			trimOutsideSelection: () => handleEdit('trim-outside-selection'),
			silenceSelection: restricted('audioGenerators', () => generateSelectionSilence()),
			labeledCut: (markerId?: string) => handleEdit('labeled-cut', { markerId }),
			labeledDelete: (markerId?: string) => handleEdit('labeled-delete', { markerId }),
			labeledCutLeaveGap: (markerId?: string) => handleEdit('labeled-split-cut', { markerId }),
			labeledDeleteLeaveGap: (markerId?: string) => handleEdit('labeled-split-delete', { markerId }),
			labeledSilence: restricted('audioGenerators', (markerId?: string) => handleEdit('labeled-silence', { markerId })),
			labeledCopy: (markerId?: string) => handleEdit('labeled-copy', { markerId }),
			labeledSplit: (markerId?: string) => handleEdit('labeled-split', { markerId }),
			labeledJoin: (markerId?: string) => handleEdit('labeled-join', { markerId }),
			labeledDisjoin: (markerId?: string) => handleEdit('labeled-disjoin', { markerId }),
		}),
		transport: Object.freeze({
			playPause: yieldProgramPlayhead(() => state.recorder ? scope.toggleRecordingPause() : handleTransport('play')),
			playStopSelect: yieldProgramPlayhead(() => handleTransport('play-stop-select')),
			playCutPreview: yieldProgramPlayhead(() => handleTransport('cut-preview')),
			playSelection: yieldProgramPlayhead(() => handleTransport('play-selection')),
			playSpectralSelection: restricted('audioSpectralEditing', yieldProgramPlayhead(() => handleTransport('play-spectral-selection'))),
			playAtSpeed: yieldProgramPlayhead((rate: number = state.playAtSpeedRate) => handlePlayAtSpeed(rate)),
			setPlayAtSpeedRate,
			stop: yieldProgramPlayhead(() => handleTransport('stop')),
			seek: yieldProgramPlayhead((frame: number) => {
				if (state.recordingStarting || state.recordingAdmissionPending || state.timedRecordingPreparing || state.timedRecording || state.recorder) {
					return engine.getPositionFrames();
				}
				endScrub();
				return engine.seek(normalizePlaybackFrame(frame));
			}),
			scrub: yieldProgramPlayhead(handleScrub),
			endScrub: yieldProgramPlayhead(endScrub),
			jumpStart: yieldProgramPlayhead(() => handleTransport('jump-start')),
			jumpEnd: yieldProgramPlayhead(() => handleTransport('jump-end')),
			rewind: yieldProgramPlayhead(() => handleTransport('rewind')),
			forward: yieldProgramPlayhead(() => handleTransport('forward')),
			toggleLoop: () => handleTransport('loop'),
			clearLoop: clearLoopRegion,
			setLoopRegion,
			loopToSelection: setLoopRegionToSelection,
			selectionToLoop: setSelectionToLoopRegion,
			setLoopInOut: setLoopRegionInOut,
			toggleSelectionFollowsLoop: toggleSelectionFollowsLoop,
			toggleMetronome,
		}),
		recording: createRecordingActionFacade(scope, restricted),
		capture: Object.freeze({ ...framescaperCaptureActions }), webVcr: Object.freeze({ ...framescaperWebVcrActions }),
		metering: Object.freeze({
			pause: pauseLoudnessMeasurement,
			continue: continueLoudnessMeasurement,
			reset: resetLoudnessMeasurement,
		}),
		audioDevices: Object.freeze({
			requestAccess: requestInputAccess,
			refresh: (options: Parameters<typeof refreshAudioDevices>[0] = { probe: true }) => refreshAudioDevices(options),
			setPreferredInput: setPreferredInputDevice,
			setPreferredInputChannelCount,
			setRecordingSampleRate,
			...createAuditionOutputActions(scope),
			configureDisplayInput,
			setPlaybackGain: (gain: number) => {
				const value = engine.setPlaybackGain(Number(gain));
				scope.playbackPreviews?.setGain(value);
				publishDocumentSnapshot();
				return value;
			},
		}),
		storage: Object.freeze({
			refresh: refreshStorageUsage,
			requestPersistence: requestStoragePersistence,
			cleanupDisposable: cleanupDisposableStorage,
			cleanupDerivatives: cleanupDerivativeCache,
		}),
		timeline: Object.freeze({
			...selection,
			setView: setTimelineView,
			setAllTracksView: setAllTracksView,
			toggleRms: toggleRmsWaveform,
			toggleVerticalRulers,
			toggleScrollViewToPlayhead,
			togglePinnedPlayhead,
			toggleRulerPlayback,
			setViewportWidth: setTimelineViewportWidth,
			setChannelHeightRatio: setTrackChannelHeightRatio,
			setZoom,
			zoomIn: (factor?: number) => updateZoom('in', undefined, factor),
			zoomOut: (factor?: number) => updateZoom('out', undefined, factor),
			zoomFit: (viewportWidth: number) => updateZoom('fit', viewportWidth),
			fitHeight: () => setAutoFitTrackHeight(true),
			resizeTrackHeight, fitTracksToHeight: fitTrackHeights,
			setVisibleTrackHeights,
			getClipVisualData,
			getVisibleClips,
			requestFrequencyWaveform: (clipId: string, window: Readonly<{
				startFrame?: number;
				endFrame?: number;
			}> = {}) => requestFrequencyWaveform(
				clipId,
				{ ...state.preferences?.waveformVisualization, ...window },
			),
			requestWaveformPcmWindow,
		}),
		timelineAnnotations: createTimelineAnnotationActionFacade({
			service: timelineAnnotationService, regularInterval: regularIntervalAnnotationController.create,
			restricted,
		}),
		sequences: Object.freeze({
			view: (...args: Parameters<typeof sequenceTimingService.view>) => sequenceTimingService.view(...args),
			update: restricted('sequenceTiming', yieldProgramPlayhead((sequenceId: string, changes: Readonly<Record<string, unknown>>) => (
				sequenceTimingService.update(sequenceId, structuredClone(changes))
			))),
			label: (...args: Parameters<typeof sequenceTimingService.label>) => sequenceTimingService.label(...args),
			playheadLabel: (...args: Parameters<typeof sequenceTimingService.playheadLabel>) => sequenceTimingService.playheadLabel(...args),
			snapSample: (...args: Parameters<typeof sequenceTimingService.snapSample>) => sequenceTimingService.snapSample(...args),
			stepPlayhead: yieldProgramPlayhead((...args: Parameters<typeof sequenceTimingService.stepPlayhead>) => sequenceTimingService.stepPlayhead(...args)),
			seekLabel: yieldProgramPlayhead((...args: Parameters<typeof sequenceTimingService.seekLabel>) => sequenceTimingService.seekLabel(...args)),
			...sequenceExtensions,
		}),
		trackFolders: Object.freeze({
			create: restricted('trackFolders', (...args: Parameters<typeof trackFolderService.createFolder>) => trackFolderService.createFolder(...args)),
			rename: restricted('trackFolders', (...args: Parameters<typeof trackFolderService.renameFolder>) => trackFolderService.renameFolder(...args)),
			update: restricted('trackFolders', (...args: Parameters<typeof trackFolderService.updateFolder>) => trackFolderService.updateFolder(...args)),
			toggleCollapsed: restricted('trackFolders', (...args: Parameters<typeof trackFolderService.toggleCollapsed>) => trackFolderService.toggleCollapsed(...args)),
			remove: restricted('trackFolders', (...args: Parameters<typeof trackFolderService.removeFolder>) => trackFolderService.removeFolder(...args)),
			moveNode: restricted('trackFolders', (...args: Parameters<typeof trackFolderService.moveNode>) => trackFolderService.moveNode(...args)),
			wrapSelection: restricted('trackFolders', (...args: Parameters<typeof trackFolderService.wrapTracksIntoFolder>) => trackFolderService.wrapTracksIntoFolder(...args)),
			select: restricted('trackFolders', (...args: Parameters<typeof trackFolderService.selectFolder>) => trackFolderService.selectFolder(...args)),
			selectedFolderId: (...args: Parameters<typeof trackFolderService.selectedFolderId>) => trackFolderService.selectedFolderId(...args),
		}),
		...createProjectOwnedFeatureActionFacades({ capabilities, product, audioWarpService, dialogueAlignmentService, takeCompService }),
		sampleEdit: Object.freeze({
			setMode: restricted('audioSampleEditing', setSampleEditMode),
			pencil: restricted('audioSampleEditing', applySamplePencil),
			smooth: restricted('audioSampleEditing', smoothSelectedSamples),
			cancel: cancelSampleEdit,
		}),
		spectral: Object.freeze({
			boxSelect: restricted('audioSpectralEditing', (...args: Parameters<typeof effectSelectionService.setSpectralBoxSelection>) => effectSelectionService.setSpectralBoxSelection(...args)),
			brushSelect: restricted('audioSpectralEditing', (...args: Parameters<typeof effectSelectionService.setSpectralBrushSelection>) => effectSelectionService.setSpectralBrushSelection(...args)),
			delete: restricted('audioSpectralEditing', () => applySpectralSelection(-Infinity)),
			amplify: restricted('audioSpectralEditing', (gainDb: number = 6) => applySpectralSelection(gainDb)),
		}),
		track: Object.freeze({
			add: addTrack,
			addVideo: addVideoTrackPair,
			// Compatibility aliases for Audacity's two add-track commands. The
			// resulting browser track has no media layout until it contains clips.
			addMono: addTrack,
			addStereo: addTrack,
			addLabel: addLabelTrack, ...trackStructuralOperations,
			update: (trackId: string | null, changes: Readonly<Record<string, unknown>>) => commit({ type: 'track/update', trackId, changes: admitRackEffectActivation(getProject(), 'track', trackId, changes, copy.effectUnsupported) }, { selectTrackId: trackId }),
			reorder: reorderTrack,
			moveUp: (trackId: string | null = state.selectedTrackId) => moveTrack(trackId, 'up'),
			moveDown: (trackId: string | null = state.selectedTrackId) => moveTrack(trackId, 'down'),
			moveTop: (trackId: string | null = state.selectedTrackId) => moveTrack(trackId, 'top'),
			moveBottom: (trackId: string | null = state.selectedTrackId) => moveTrack(trackId, 'bottom'),
			makeStereo: restricted('audioEffects', makeStereoTrack),
			swapChannels: restricted('audioEffects', swapTrackChannels),
			splitStereoLR: restricted('audioEffects', (trackId: string | null = state.selectedTrackId) => splitStereoTrack(trackId, true)),
			splitStereoCenter: restricted('audioEffects', (trackId: string | null = state.selectedTrackId) => splitStereoTrack(trackId, false)),
			decreaseHeight: (trackId: string | null = state.selectedTrackId) => adjustTrackHeight(trackId, -16),
			increaseHeight: (trackId: string | null = state.selectedTrackId) => adjustTrackHeight(trackId, 16),
			decreaseAllHeights: () => adjustAllTrackHeights(-16),
			increaseAllHeights: () => adjustAllTrackHeights(16),
			setDisplayMode: setTrackDisplayMode,
			setRate: restricted('audioEffects', setTrackRate),
			setWaveformView: (trackId: string | null = state.selectedTrackId) => setTrackDisplayMode(trackId, 'waveform'),
			setThreeBandWaveformView: restricted('audioSpectralEditing', (trackId: string | null = state.selectedTrackId) => setTrackDisplayMode(trackId, 'waveform-three-band')),
			setRainbowWaveformView: restricted('audioSpectralEditing', (trackId: string | null = state.selectedTrackId) => setTrackDisplayMode(trackId, 'waveform-rainbow')),
			setSpectrogramView: restricted('audioSpectralEditing', (trackId: string | null = state.selectedTrackId) => setTrackDisplayMode(trackId, 'spectrogram')),
			setMultiView: restricted('audioSpectralEditing', (trackId: string | null = state.selectedTrackId) => setTrackDisplayMode(trackId, 'multiview')),
			mixAndRender: restricted('audioEffects', mixAndRenderTracks),
			resample: restricted('audioEffects', resampleTrack),
			duplicate: (trackId: string | null) => duplicateTrack(findTrack(getProject(), trackId)),
			remove: (trackId: string | null) => commit({ type: 'track/remove', trackId }),
		}),
		mixer: Object.freeze({
			...createMixerParameterActions(scope),
			addBus: (busType: AudioEditorCommandPayloads['mixer/bus-add']['busType'], options: Readonly<Record<string, unknown>> = {}) => {
				const id = options.id || createStableId(`${busType}-bus`);
				commit({ type: 'mixer/bus-add', busType, bus: { ...options, id } });
				return id;
			},
			updateBus: (busType: AudioEditorCommandPayloads['mixer/bus-add']['busType'], busId: string, changes: Readonly<Record<string, unknown>>) => commit({ type: 'mixer/bus-update', busType, busId, changes: admitRackEffectActivation(getProject(), busType, busId, changes, copy.effectUnsupported) }),
			removeBus: (busType: AudioEditorCommandPayloads['mixer/bus-add']['busType'], busId: string) => commit({ type: 'mixer/bus-remove', busType, busId }),
			setRoute: (trackId: string | null, changes: Readonly<Record<string, unknown>>) => commit({ type: 'mixer/route-update', trackId, changes }),
			setSend: (trackId: string | null, sendId: string, gain: number) => commit({
				type: 'mixer/route-update', trackId, changes: { sends: { [sendId]: gain } },
			}),
			updateMaster: (changes: Readonly<Record<string, unknown>>) => commit({ type: 'master/update', changes: admitRackEffectActivation(getProject(), 'master', null, changes, copy.effectUnsupported) }),
		}),
		generators: Object.freeze({
			generate: restricted('audioGenerators', generateSignal), repeatLast: restricted('audioGenerators', repeatLastGenerator),
		}),
		nyquist: Object.freeze({
			evaluate: restricted('audioEffects', (...args: Parameters<typeof runNyquistEvaluation>) => runNyquistEvaluation(...args)),
			preview: restricted('audioEffects', (request: Readonly<Record<string, unknown>>) => runNyquistEvaluation({ ...request, preview: true })),
			cancel: cancelNyquistEvaluation,
		}),
		labels,
		metadata: Object.freeze({
			update: (changes: Readonly<Record<string, unknown>>) => commit({ type: 'metadata/update', changes }),
		}),
		recordingNotes: createRecordingNotesActionFacade({ getProject, commit }),
		trackPlaylists: createTrackPlaylistActionFacade({ getProject, commit, createId: createStableId,
			prepare: afterMidiEdits(() => undefined), assertActive: () => scope.assertActive?.(),
			captureGeneration: scope.captureProjectGeneration, assertGeneration: scope.assertProjectGeneration }),
		sessionSnapshots: createSessionSnapshotActionFacade({ getProject, commit, createId: createStableId,
			prepare: afterMidiEdits(() => flushProject({ prepareCurrentSnapshot: true })), save: saveNow, prepareRestore: afterMidiEdits(() => undefined),
			assertActive: () => scope.assertActive?.(), captureGeneration: scope.captureProjectGeneration, assertGeneration: scope.assertProjectGeneration }),
		preferences: createPreferenceActionGroup(scope, recordingPreferences),
		clipSourcePreview: Object.freeze({ ...scope.clipSourcePreviewService }),
		clip: Object.freeze({
			editSpreadsheet: restricted('audioEffects', createClipSpreadsheetAction(scope)),
			pasteSpreadsheet: restricted('audioEffects', pasteClipSpreadsheet),
			update: (clipId: string, changes: Readonly<Record<string, unknown>>) => commit({ type: 'clip/update', clipId, changes }, { selectClipId: clipId }),
			setTimePitch: restricted('audioEffects', setClipTimePitch),
			setTimePitchMany: restricted('audioEffects', setClipsTimePitch),
			stretch: restricted('audioEffects', stretchClip),
			toggleStretchToTempo: restricted('audioEffects', toggleStretchToTempo),
			resetPitchSpeed: restricted('audioEffects', resetClipPitchSpeed),
			renderPitchSpeed: restricted('audioEffects', renderClipPitchSpeed),
			resample: restricted('audioEffects', resampleClip),
			reinterpret: restricted('audioEffects', reinterpretClip),
			move: moveClips,
			moveToNewTrack: moveClipsToNewTrack,
			trim: trimClips,
			overwrite: overwriteClips,
			remove: (clipId: string) => commit({ type: 'clip/remove', clipId }),
			reverse: restricted('audioEffects', (clipId: string) => handleClipAction('reverse', clipId)),
			invert: restricted('audioEffects', (clipId: string) => handleClipAction('invert', clipId)),
			normalizePeak: restricted('audioEffects', (clipId: string) => handleClipAction('normalize-peak', clipId)),
			normalizeLoudness: restricted('audioEffects', (clipId: string) => handleClipAction('normalize-lufs', clipId)),
			materializeFreesoundUpload: materializeFreesoundUploadClip,
		}),
		effects: Object.freeze({
			reduceMicrophoneBleed: restricted('audioEffects', scope.reduceMicrophoneBleed),
			setSourceSelection: scope.setSourceSelection, readSourceSelection: scope.readSourceSelection, readSourceSelectionDuration: scope.readSourceSelectionDuration, readSourceSelectionSampleRate: scope.readSourceSelectionSampleRate, loadSourceAudio: scope.loadSourceAudio, loadSourceAudioWindow: scope.loadSourceAudioWindow, readSelectionTargetLocked: scope.readSelectionTargetLocked,
			add: restricted('audioEffects', addEffect),
			update: restricted('audioEffects', updateRackEffect),
			copy: restricted('audioEffects', copyRackEffect),
			beginRackEffectGesture: restricted('audioEffects', beginRackEffectGesture),
			previewRackEffect: restricted('audioEffects', previewRackEffect),
			commitRackEffectGesture: restricted('audioEffects', commitRackEffectGesture),
			cancelRackEffectGesture: restricted('audioEffects', cancelRackEffectGesture),
			beginParametricEqGesture: restricted('audioEffects', beginParametricEqGesture),
			previewParametricEq: restricted('audioEffects', previewParametricEq),
			commitParametricEqGesture: restricted('audioEffects', commitParametricEqGesture),
			cancelParametricEqGesture: restricted('audioEffects', cancelParametricEqGesture),
			auditionParametricEq: (...args: Parameters<NonNullable<typeof engine.auditionParametricEq>>) => engine.auditionParametricEq?.(...args) ?? false,
			readParametricEqSpectrum: (...args: Parameters<NonNullable<typeof engine.readParametricEqSpectrum>>) => engine.readParametricEqSpectrum?.(...args) ?? null,
			readDynamicsAnalysis: (...args: Parameters<NonNullable<typeof engine.readDynamicsAnalysis>>) => engine.readDynamicsAnalysis?.(...args) ?? null,
			readSelectionParametricEqSpectrum: (...args: Parameters<EngineParametricEqPreview['readSpectrum']>) => {
				const source = state.audacityPreviewSource;
				return source && 'readSpectrum' in source ? source.readSpectrum?.(...args) ?? null : null;
			},
			auditionSelectionParametricEq: (bandId: string | number | null) => {
				return effectPreviewState.auditionParametricEq(bandId);
			},
			remove: restricted('audioEffects', (scope: AudioEditorCommandPayloads['effect/remove']['scope'], trackId: string | null, effectId: string) => commit({ type: 'effect/remove', scope, trackId, busId: trackId, effectId })),
			reorder: restricted('audioEffects', (scope: AudioEditorCommandPayloads['effect/remove']['scope'], trackId: string | null, effectId: string, toIndex: number) => commit({ type: 'effect/reorder', scope, trackId, busId: trackId, effectId, toIndex })),
			copyStack: restricted('audioEffects', copyEffectStack),
			pasteStack: restricted('audioEffects', pasteEffectStack),
			setMasterGain: (gain: number) => commit({ type: 'master/update', changes: { gain: Math.max(0, Math.min(4, Number(gain))) } }),
			setSelectionType: restricted('audioEffects', (type: string) => { effectSnapshot.cancel(); return prepareAudacityEffectFromController(type, effectSnapshot.beforeRead()); }),
			setSelectionParams: restricted('audioEffects', setAudacityEffectParamsFromController),
			setControlTrack: restricted('audioEffects', setAudacityControlTrack),
			captureNoiseProfile: restricted('audioEffects', effectSnapshot.run(captureSelectedNoiseProfile)),
			captureRackNoiseProfile: restricted('audioEffects', effectSnapshot.run(captureRackNoiseProfileFromController)),
			applySelection: restricted('audioEffects', effectSnapshot.run(applyAudacityEffectFromController)),
			previewSelection: restricted('audioEffects', effectSnapshot.run(previewAudacityEffectFromController)),
			cancelPreview: () => { effectSnapshot.cancel(); return cancelAudacityEffectPreview(); },
			cancelSelection: () => { effectSnapshot.cancel(); return cancelSelectedAudacityEffect(); },
			repeatLast: restricted('audioEffects', effectSnapshot.run(repeatLastAudacityEffect)),
			presets: createEffectPresetActions(effectLibraryScope, restricted),
		}),
		macros,
		analysis: createMidiPendingAnalysisActions<NonNullable<ReturnType<typeof getProject>>>(analysisService, { ...midi, getProject,
			prepareAudio: scope.prepareEffectSnapshotSources, captureTarget: clipboardSelection,
			active: () => state.phase !== 'disposing' && state.phase !== 'disposed',
		}, action => restricted('audioAnalysis', action)),
		export: Object.freeze({ ...exportActions, exportEdl: afterMidiEdits(exportActions.exportEdl),
			exportOtio: afterMidiEdits(exportActions.exportOtio), exportFcpxml: afterMidiEdits(exportActions.exportFcpxml), exportOmf: afterMidiEdits(exportActions.exportOmf), exportAdl: afterMidiEdits(exportActions.exportAdl), exportAaf: afterMidiEdits(exportActions.exportAaf) }),
		media: createProjectMediaActionGroup({
			state, getProject, store, publishDocumentSnapshot, setStatus, copy, fileService, ffmpeg, commit, saveScape: () => Promise.resolve(saveCurrentScape()),
		}),
	});
	// A macro's bare commands walk this tree, and it does not exist until the
	// groups that make it up have all been built.
	macros.bindEditorActions(actions);
	return actions;
}

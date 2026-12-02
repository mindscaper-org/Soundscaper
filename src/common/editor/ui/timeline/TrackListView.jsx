import { useMemo, useState } from 'react';
import { editorProjectEditSessionKey } from '../project-edit-session-key.ts';
import { selectAudioEditorBusyBlock } from '../../edit-blocking.ts';
import { inspectTrackFolderSnapshot } from './track-folder-inspection-snapshot.ts';
import { useSearchFolderReveal } from './useSearchFolderReveal.ts';

import { MemoizedAudioTrackRow } from './MemoizedAudioTrackRow.jsx';
import { EMPTY_TIMELINE_CLIPS } from './constants.ts';
import { normalizeWaveformRulerState } from './geometry.ts';
import { LabelTrackRow } from './LabelTrackRow.jsx';
import { audioEditorAsymmetricStereoHeightsAvailable } from './stereo-channel-height-runtime.ts';
import { TrackFolderRow } from './TrackFolderRow.jsx';
import { FolderContentOverview } from './FolderContentOverview.tsx';
import { TrackViewportRow } from './TrackViewportRow.tsx';
import {
	planTrackListRows,
	resolveTrackFolderMoveKey,
	resolveTrackFolderTreeKey,
	trackFolderRowDomId,
} from './track-folder-ui-model.ts';
import { VideoTrackRow } from './VideoTrackRow.jsx';
import { resolveTrackAutomationCopy } from '../soundscaper-workflow-product-runtime.tsx';

/**
 * The timeline's track rows, extracted verbatim from the workspace view so the
 * folder tree has a home with headroom. Rendering, DOM attributes, and row
 * ordering are unchanged: rows follow `project.tracks`, which is the hierarchy
 * preorder on foldered documents.
 */
export function TrackListView(props) {
	return <TrackListViewSession key={`${editorProjectEditSessionKey(props.controller, props.project?.id)}:${Boolean(props.snapshot.readOnly)}`} {...props} />;
}

function TrackListViewSession({
	project,
	searchRevealRequest,
	controller,
	projectIndex,
	visualTrackHeight,
	documentSelection,
	timeSelection,
	selectedTrackIds,
	minHeight,
	snapshot,
	selectedClipIdSet,
	draggingClipIds,
	clipDragPreview,
	projectBinDragPreview,
	mutationsBlocked,
	locale,
	copy,
	run,
	setTrackMenu,
	openClipMenu,
	openTrackRulerFlyout,
	onOpenEffects,
	onOpenClipProperties,
	focusTimelineRuler,
	focusTrackContainer,
	focusTrackPanelControl,
	focusTrackClip,
	focusTrackRuler,
	focusSelectionToolbar,
	isFlatNavigation,
	trackBaseTabIndex,
	panelWidth,
	trackHeaderWidth = panelWidth,
	timelineWidth,
	verticalRulerWidth,
	pixelsPerSecond,
	sampleRate,
	renderOriginX = 0,
	renderViewportStartFrame,
	viewportDurationFrames,
	waveformRulerState,
	updateWaveformRuler,
	recordingPreviews = EMPTY_TIMELINE_CLIPS,
	waveformCache,
	automationToolEnabled,
	automationRuntime,
	automationControls,
	showAutomationOverlay = true,
	spectralBrushEnabled,
	showArmControls,
	displayAudioSupported,
}) {
	const rowCopy = useMemo(() => ({ ...copy, ...resolveTrackAutomationCopy(locale, copy) }), [copy, locale]);
	const asymmetricStereoHeightsAvailable = audioEditorAsymmetricStereoHeightsAvailable(
		snapshot.preferences?.editing,
		snapshot.preferences?.workspace?.activeId,
	);
	const [activeFolderId, setActiveFolderId] = useState(null);
	const [editingFolderId, setEditingFolderId] = useState(null);
	const [collapsedOverrides, setCollapsedOverrides] = useState(() => new Map());
	useSearchFolderReveal(project, controller, searchRevealRequest, snapshot.trackFolders, setCollapsedOverrides);
	const inspectReadOnly = Boolean(snapshot.readOnly) && !selectAudioEditorBusyBlock(snapshot).blocked;
	const plan = useMemo(
		() => planTrackListRows(inspectTrackFolderSnapshot(snapshot.trackFolders, collapsedOverrides), project.tracks, project.trackFolders || []),
		[snapshot.trackFolders, collapsedOverrides, project.tracks, project.trackFolders],
	);
	const trackIndexById = useMemo(
		() => new Map(project.tracks.map((track, index) => [track.id, index])),
		[project.tracks],
	);
	const recordingPreviewByTrackId = useMemo(() => {
		const byTrackId = new Map();
		for (const preview of recordingPreviews) {
			const trackId = preview.trackId;
			if (!byTrackId.has(trackId)) byTrackId.set(trackId, preview);
		}
		return byTrackId;
	}, [recordingPreviews]);
	const trackFolderActions = controller.actions.trackFolders;
	const contentFolderId = trackFolderActions.selectedFolderId();
	const selectFolder = (folderId) => {
		setActiveFolderId(folderId);
		run(() => trackFolderActions.select(folderId));
	};
	const toggleFolderCollapsed = (folderId) => {
		if (inspectReadOnly || !mutationsBlocked && collapsedOverrides.has(folderId)) {
			const row = plan.folderRows.find(candidate => candidate.id === folderId);
			if (row) setCollapsedOverrides(current => new Map(current).set(folderId, !row.collapsed));
		} else if (!mutationsBlocked) run(() => trackFolderActions.toggleCollapsed(folderId));
	};
	const setFolderFlag = (folderId, flag, value) => !mutationsBlocked
		&& run(() => trackFolderActions.update(folderId, { [flag]: value }));
	const focusFolderRow = (folderId) => {
		setActiveFolderId(folderId);
		const row = document.getElementById(trackFolderRowDomId(folderId));
		if (row) row.focus();
	};
	const moveNode = (sequenceId, nodeId, parentFolderId, index) => !mutationsBlocked
		&& run(() => trackFolderActions.moveNode(sequenceId, nodeId, parentFolderId, index));
	const renameFolder = (folderId, name) => {
		setEditingFolderId(null);
		const trimmed = typeof name === 'string' ? name.trim() : '';
		const current = plan.folderRows.find((candidate) => candidate.id === folderId);
		if (!trimmed || trimmed === current?.name || mutationsBlocked) return;
		run(() => trackFolderActions.rename(folderId, trimmed));
	};
	const onFolderKeyDown = (event, folderId) => {
		if (editingFolderId !== null || event.defaultPrevented || event.ctrlKey || event.metaKey) return;
		if (event.altKey) {
			const move = resolveTrackFolderMoveKey(event.key, folderId, plan);
			if (move === null) return;
			event.preventDefault();
			event.stopPropagation();
			moveNode(move.sequenceId, move.nodeId, move.parentFolderId, move.index);
			return;
		}
		const intent = resolveTrackFolderTreeKey(event.key, folderId, plan);
		if (intent === null) return;
		event.preventDefault();
		event.stopPropagation();
		if (intent.kind === 'focus') focusFolderRow(intent.folderId);
		else if (intent.kind === 'expand' || intent.kind === 'collapse') toggleFolderCollapsed(intent.folderId);
		else if (intent.kind === 'activate') {
			selectFolder(intent.folderId);
			if (!mutationsBlocked) setEditingFolderId(intent.folderId);
		}
	};
	const renderTrack = (track, trackIndex) => track.type === 'label' ? (
				<LabelTrackRow
					key={track.id}
					controller={controller}
					track={track}
					visualHeight={visualTrackHeight(track)}
					trackIndex={trackIndex}
					panelWidth={panelWidth}
					trackHeaderWidth={trackHeaderWidth}
					timelineWidth={timelineWidth}
					verticalRulerWidth={verticalRulerWidth}
					pixelsPerSecond={pixelsPerSecond}
					sampleRate={sampleRate}
					renderOriginX={renderOriginX}
					renderViewportStartFrame={renderViewportStartFrame} viewportDurationFrames={viewportDurationFrames}
					selection={documentSelection}
					timeSelection={timeSelection}
					rangeSelected={selectedTrackIds?.has(track.id) === true}
					selected={snapshot.selectedTrackId === track.id}
					blocked={mutationsBlocked}
					copy={copy}
					run={run}
					onMenu={(anchor) => setTrackMenu({ trackId: track.id, anchor })}
				/>
			) : track.type === 'video' ? (
				<VideoTrackRow
					key={track.id}
					controller={controller}
					presentationProject={snapshot.project}
					track={track}
					visualHeight={visualTrackHeight(track)}
					trackClips={projectIndex.clipsByTrackId.get(track.id) || EMPTY_TIMELINE_CLIPS}
					clipLookup={projectIndex.clipById}
					sourceLookup={projectIndex.sourceById}
					trackIndex={trackIndex}
					trackCount={project.tracks.length}
					isFlatNavigation={isFlatNavigation}
					trackBaseTabIndex={trackBaseTabIndex}
					panelWidth={panelWidth}
					trackHeaderWidth={trackHeaderWidth}
					renderViewportStartFrame={renderViewportStartFrame}
					viewportDurationFrames={viewportDurationFrames}
					pixelsPerSecond={pixelsPerSecond}
					sampleRate={sampleRate}
					timelineWidth={timelineWidth}
					verticalRulerWidth={verticalRulerWidth}
					timeSelection={timeSelection}
					rangeSelected={selectedTrackIds?.has(track.id) === true}
					selectedTrackId={snapshot.selectedTrackId}
					selectedClipId={snapshot.selectedClipId}
					selectedClipIdSet={selectedClipIdSet}
					draggingClipIds={draggingClipIds}
					clipDragPreview={clipDragPreview}
					projectBinDragPreview={projectBinDragPreview}
					blocked={mutationsBlocked}
					copy={copy}
					run={run}
					onMenu={(anchor) => setTrackMenu({ trackId: track.id, anchor })}
					onOpenClipMenu={openClipMenu}
					onOpenClipProperties={onOpenClipProperties}
					clipStyle={snapshot.preferences?.appearance?.clipStyle}
					onFocusTimelineRuler={focusTimelineRuler}
					onFocusTrackContainer={focusTrackContainer}
					onFocusTrackPanelControl={focusTrackPanelControl}
					onFocusTrackClip={focusTrackClip}
					onFocusSelectionToolbar={focusSelectionToolbar}
				/>
			) : (
				<MemoizedAudioTrackRow
					key={track.id}
					controller={controller}
					project={project}
					track={track}
					visualHeight={visualTrackHeight(track)}
					trackClips={projectIndex.clipsByTrackId.get(track.id) || EMPTY_TIMELINE_CLIPS}
					clipLookup={projectIndex.clipById}
					sourceLookup={projectIndex.sourceById}
					trackIndex={trackIndex}
					trackCount={project.tracks.length}
					isFlatNavigation={isFlatNavigation}
					trackBaseTabIndex={trackBaseTabIndex}
					panelWidth={panelWidth}
					trackHeaderWidth={trackHeaderWidth}
					renderViewportStartFrame={renderViewportStartFrame}
					viewModelRevision={snapshot}
					viewportDurationFrames={viewportDurationFrames}
					pixelsPerSecond={pixelsPerSecond}
					sampleRate={sampleRate}
					timelineWidth={timelineWidth}
					verticalRulerWidth={verticalRulerWidth}
					selection={timeSelection}
					rangeSelected={selectedTrackIds?.has(track.id) === true}
					spectralSelection={documentSelection?.frequencyRange ? documentSelection : null}
					selectedTrackId={snapshot.selectedTrackId}
					selectedClipId={snapshot.selectedClipId}
					selectedClipIdSet={selectedClipIdSet}
					timelineView={snapshot.timeline?.view}
					asymmetricStereoHeightsAvailable={asymmetricStereoHeightsAvailable}
					channelHeightRatio={snapshot.timeline?.trackChannelHeightRatios?.[track.id]}
					showRms={Boolean(snapshot.timeline?.showRms)}
					waveformDisplay={snapshot.preferences?.waveformDisplay}
					showFadeShapeHandles={Boolean(snapshot.preferences?.view?.showFadeShapeHandles)}
					waveformRulerFormat={normalizeWaveformRulerState(waveformRulerState[track.id], snapshot.preferences?.waveformDisplay?.rulerFormat).format}
					waveformZoom={normalizeWaveformRulerState(waveformRulerState[track.id]).zoom}
					onWaveformZoom={(zoom) => updateWaveformRuler(track.id, { zoom })}
					clipStyle={snapshot.preferences?.appearance?.clipStyle}
					recordingPreview={recordingPreviewByTrackId.get(track.id) || null}
					draggingClipIds={draggingClipIds}
					clipDragPreview={clipDragPreview}
					projectBinDragPreview={projectBinDragPreview}
					waveformCache={waveformCache}
					automationToolEnabled={automationToolEnabled}
					automationRuntime={automationRuntime}
					automationTargets={automationControls?.targetsByTrackId.get(track.id) || []}
					automationTarget={showAutomationOverlay
						? automationControls?.selectedTargetByTrackId.get(track.id) || null
						: null}
					onAutomationTarget={(targetKey) => automationControls?.selectTarget(track.id, targetKey)}
					spectralBrushEnabled={spectralBrushEnabled}
					blocked={mutationsBlocked}
					canonicalVideoTrim={snapshot.capabilities?.videoCompositing === true}
					showArmControls={showArmControls}
					displayAudioSupported={displayAudioSupported}
					recordingInputs={snapshot.recordingInputs}
					copy={rowCopy}
					run={run}
					onMenu={(anchor) => setTrackMenu({ trackId: track.id, anchor })}
					onOpenEffects={onOpenEffects}
					onOpenClipProperties={onOpenClipProperties}
					onOpenClipMenu={openClipMenu}
					onOpenRulerFlyout={(displayMode, event) => openTrackRulerFlyout(track, displayMode, event)}
					onFocusTimelineRuler={focusTimelineRuler}
					onFocusTrackContainer={focusTrackContainer}
					onFocusTrackPanelControl={focusTrackPanelControl}
					onFocusTrackClip={focusTrackClip}
					onFocusTrackRuler={focusTrackRuler}
					onFocusSelectionToolbar={focusSelectionToolbar}
				/>
			);
	return (
		<div className="audio-editor-track-list" data-track-list style={{ minHeight }}>
			{plan.hasFolders && (
				<div
					className="audio-editor-track-folder-tree-anchor"
					role="tree"
					aria-label={copy.trackFolderTree}
					aria-owns={plan.treeOwnedIds}
				/>
			)}
			{plan.entries.map((entry) => {
				if (entry.kind === 'folder') {
					return entry.row.rowHidden ? null : (
						<TrackFolderRow
							key={`folder:${entry.row.id}`}
							row={entry.row}
							plan={plan}
							copy={copy}
							blocked={mutationsBlocked}
							collapseBlocked={mutationsBlocked && !inspectReadOnly}
							selected={activeFolderId === entry.row.id}
							activeFolderId={activeFolderId}
							isFlatNavigation={isFlatNavigation}
							panelWidth={panelWidth}
							trackHeaderWidth={trackHeaderWidth}
							editing={editingFolderId === entry.row.id}
							onSelect={selectFolder}
							onKeyDown={onFolderKeyDown}
							onToggleCollapsed={toggleFolderCollapsed}
							onSetFlag={setFolderFlag}
							onMenu={(folderId, anchor) => setTrackMenu({ folderId, anchor })}
							onRename={renameFolder}
							onDropNode={(nodeId, target) => moveNode(
								target.sequenceId,
								nodeId,
								target.id,
								Number.MAX_SAFE_INTEGER,
							)}
						>
							{contentFolderId === entry.row.id && <FolderContentOverview project={project} folderId={entry.row.id}
								name={entry.row.name} copy={copy} selection={documentSelection} controller={controller}
								pixelsPerSecond={pixelsPerSecond} sampleRate={sampleRate} renderOriginX={renderOriginX} run={run} />}
						</TrackFolderRow>
					);
				}
				if (entry.rowHidden) return null;
				const trackIndex = trackIndexById.get(entry.trackId);
				const track = trackIndex === undefined ? undefined : project.tracks[trackIndex];
				if (track === undefined) return null;
				// Deep sessions mount rows on demand. Speed keeps visited rows warm.
				return (
					<TrackViewportRow
						key={track.id}
						enabled={project.tracks.length > 24}
						retainOffscreen={snapshot.preferences?.performance?.optimizeFor === 'speed'}
						trackId={track.id}
						trackType={track.type}
						trackIndex={trackIndex}
						trackName={track.name}
						height={visualTrackHeight(track)}
						panelWidth={panelWidth}
						headerWidth={trackHeaderWidth}
						tabIndex={isFlatNavigation ? 0 : trackBaseTabIndex + trackIndex * 4}
					>
						{() => renderTrack(track, trackIndex)}
					</TrackViewportRow>
				);
			})}
			{(clipDragPreview?.createTrack || projectBinDragPreview?.createTrack) && (
				<div className="audio-editor-new-track-drop-preview" aria-live="polite">
					<span>{projectBinDragPreview?.clip?.title || copy.audioTrack}</span>
				</div>
			)}
		</div>
	);
}

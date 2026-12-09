import React, { useEffect, useState } from 'react'; import { publishedCopyFor } from '../../controller/shared/presentation-localization.ts';
import { Button } from '@soundscaper/design-system/Button';

import AudioEditorMixerPanel from './AudioEditorMixerPanel.jsx';
import ClockPanel from './ClockPanel.tsx';
import MeterWorkspacePanel from './MeterWorkspacePanel.jsx';
import LabelManagerList from './LabelManagerList.tsx';
import ProjectBinPanel from './ProjectBinPanel.jsx';
import SourceMonitorPanel from './SourceMonitorPanel.jsx';
import { useSourceMonitorPresentation } from './source-monitor-presentation.tsx';
import TimelineAnnotationWorkspacePanel from './TimelineAnnotationWorkspacePanel.tsx';
import VideoPreviewPanel from './VideoPreviewPanel.jsx';
import { SequenceTimingProjectProperties } from '../toolbar/SequenceTimingControls.jsx';
import { historyCommandLabel } from './workspace-panel-model.ts';
import { consumeEffectsFocusSuppression, hasEffectsFocusSuppression } from './workspace-preset-focus.js';
import { lazyEditorModule } from '../../../offline/lazy-module.tsx';
import { readProjectRecordingNotes } from '../../recording-notes.ts';
import { editorProjectEditSessionKey } from '../project-edit-session-key.ts';
import { resolveRuntimeProjectProjection } from '../../runtime-clip-projection.ts';
import { audioEditorTrackFrameRate } from '../AudioEditorTimeCodeInput.tsx';

const RealtimeAnalysisPanel = lazyEditorModule(() => import('../inspector/RealtimeAnalysisPanel.jsx'));
const AudioSourceMonitorPanel = lazyEditorModule(() => import('../inspector/ClipSourceMonitorPanel.tsx'));
const RecordingNotesPanel = lazyEditorModule(() => import('./RecordingNotesPanel.tsx'));
const PianoRollWorkspacePanel = lazyEditorModule(() => import('./PianoRollWorkspacePanel.tsx'));

// The docked effects rack claims keyboard focus when it opens. Moving the
// panel to another dock unmounts that rack and mounts a fresh one, which would
// claim focus again and pull it off the panel's own menu button. Remember
// which host last showed the rack so a re-mount elsewhere can tell itself
// apart from a genuine open.
let effectsPanelHost = null;

/** Whether a rack mounting in `nextHost` opens fresh rather than following a move. */
export function effectsPanelAutoFocusOnMount(previousHost, nextHost) {
	return previousHost === null || previousHost === nextHost;
}

function useEffectsPanelAutoFocus(host, controller) {
	const [autoFocus] = useState(() => !hasEffectsFocusSuppression(controller)
		&& effectsPanelAutoFocusOnMount(effectsPanelHost, host));
	useEffect(() => {
		consumeEffectsFocusSuppression(controller);
		effectsPanelHost = host;
		return () => {
			if (effectsPanelHost === host) effectsPanelHost = null;
		};
	}, [host, controller]);
	return autoFocus;
}

function DockedEffectsPanel({ host, panelActive = true, controller, ...props }) {
	const autoFocusOnOpen = useEffectsPanelAutoFocus(host, controller);
	return <AudioEditorEffectsOverlay autoFocusOnOpen={panelActive && autoFocusOnOpen} controller={controller} {...props} />;
}
const AudioEditorEffectsOverlay = lazyEditorModule(() => import('../inspector/AudioEditorEffectsOverlay.jsx'));
const FRAMESCAPER_BUILD = typeof __SCAPE_PRODUCT__ === 'undefined'
	|| __SCAPE_PRODUCT__ === 'framescaper';
const SOUNDSCAPER_BUILD = typeof __SCAPE_PRODUCT__ === 'undefined'
	|| __SCAPE_PRODUCT__ === 'soundscaper';
const DEFERRED_WORKSPACE_PANELS = Object.freeze({
	'clip-properties': lazyEditorModule(() => import('../inspector/ClipPropertiesPanel.tsx')),
	metadata: lazyEditorModule(() => import('./ProjectMetadataPanel.tsx')),
	'transcript-editing': lazyEditorModule(() => import('./TranscriptEditingPanel.tsx')),
	...(FRAMESCAPER_BUILD ? {
		'recording-setup': lazyEditorModule(() => import('./RecordingSetupPanel.tsx')),
		'web-vcr': lazyEditorModule(() => import('./WebVcrPanel.tsx')),
	} : {}),
	...(SOUNDSCAPER_BUILD ? {
		'macros-palette': lazyEditorModule(() => import('./MacrosPaletteWorkspacePanel.jsx')),
		freesound: lazyEditorModule(() => import('./FreesoundPanelContainer.tsx')),
		audiocom: lazyEditorModule(() => import('./AudiocomPanelContainer.tsx')),
		'clip-spreadsheet': lazyEditorModule(() => import('../clip-spreadsheet/ClipSpreadsheetPanel.tsx')),
	} : {}),
});

function LazyInspectorFallback({ copy }) {
	return <div className="audio-editor-timeline-loading" role="status" aria-live="polite">{copy.loading}</div>;
}

export default function WorkspacePanelContent({
	panelId,
	panelActive = true,
	dock = 'main',
	controller,
	clipPropertiesFocusRequest = /** @type {import('../../controller/composition/clip-properties-panel-opening.ts').ClipPropertiesFocusRequest | null} */ (null),
	snapshot,
	runtimeProject = /** @type {import('../../runtime-clip-projection.ts').RuntimeClipProject | null} */ (null),
	productId = snapshot.productId,
	capabilities = snapshot.capabilities,
	copy,
	locale,
	fileService, confirmFileSizeWarning = /** @type {import('../../controller/shared/file-size-warning.ts').FileSizeWarningConfirmation | undefined} */ (undefined),
	importRoutedFiles = /** @type {import('./import-workspace-routed-files.ts').ImportFilesToProjectBin | undefined} */ (undefined),
	playbackMeterSettings,
	recordingMeterSettings = /** @type {import('../meter-settings.ts').MeterSettings | undefined} */ (undefined),
	onPlaybackMeterSettingsChange = /** @type {((update: import('./meter-panel-settings.ts').MeterSettingsUpdate) => void) | undefined} */ (undefined),
	onRecordingMeterSettingsChange = /** @type {((update: import('./meter-panel-settings.ts').MeterSettingsUpdate) => void) | undefined} */ (undefined),
	clippingEnabled = false,
	run,
	showArmControls,
	displayAudioSupported,
	onOpenEffects,
	openSurface = undefined,
	onRoutingGraphGesture = /** @type {import('./soundscaper-routing-graph-gesture.ts').SoundscaperRoutingGraphGestureHandler | undefined} */ (undefined),
	onRoutingParameterGesture = /** @type {import('./soundscaper-routing-graph-gesture.ts').SoundscaperRoutingParameterGestureHandler | undefined} */ (undefined),
	effectsPanelTarget,
	onEffectWindowChange,
	blocked,
	projectBinVisible = false,
}) {
	const project = snapshot.project;
	const sourceMonitorPresentation = useSourceMonitorPresentation();
	if (panelId === 'piano-roll') {
		return <React.Suspense fallback={<LazyInspectorFallback copy={copy} />}>
			<PianoRollWorkspacePanel controller={controller} snapshot={snapshot} copy={copy} blocked={blocked} run={run} />
		</React.Suspense>;
	}
	if (panelId === 'recording-notes') {
		return <React.Suspense fallback={<LazyInspectorFallback copy={copy} />}>
			<RecordingNotesPanel
				key={project?.id}
				value={readProjectRecordingNotes(project)}
				copy={copy}
				disabled={!project || snapshot.readOnly || blocked}
				onChange={(notes) => run(() => controller.actions.recordingNotes.update(notes))}
			/>
		</React.Suspense>;
	}
	if (panelId === 'playback-meter' || panelId === 'recording-meter') {
		const recording = panelId === 'recording-meter';
		return <MeterWorkspacePanel
			kind={recording ? 'recording' : 'playback'}
			dock={dock}
			panelActive={panelActive}
			controller={controller}
			copy={copy}
			snapshot={snapshot}
			settings={recording ? recordingMeterSettings : playbackMeterSettings}
			onSettingsChange={recording ? onRecordingMeterSettingsChange : onPlaybackMeterSettingsChange}
			clippingEnabled={clippingEnabled}
			run={run}
		/>;
	}
	const DeferredWorkspacePanel = Object.hasOwn(DEFERRED_WORKSPACE_PANELS, panelId)
		? DEFERRED_WORKSPACE_PANELS[panelId]
		: null;
	if (DeferredWorkspacePanel) {
		return (
			<React.Suspense fallback={<LazyInspectorFallback copy={copy} />}>
				<DeferredWorkspacePanel
					controller={controller}
					runtimeProject={runtimeProject}
					focusRequest={panelId === 'clip-properties' ? clipPropertiesFocusRequest : undefined}
					snapshot={snapshot}
					copy={copy}
					locale={locale}
					fileService={fileService} confirmFileSizeWarning={confirmFileSizeWarning}
					run={run}
					blocked={blocked}
					panelActive={panelActive}
					projectBinVisible={projectBinVisible}
					project={project}
					sequenceEditor={panelId === 'metadata' && productId === 'framescaper' && project?.sequences?.length
						? <SequenceTimingProjectProperties project={project} snapshot={snapshot}
							controller={controller} copy={copy} run={run} />
						: null}
					disabled={panelId === 'freesound' || panelId === 'audiocom'
						? Boolean(snapshot.readOnly || blocked)
						: snapshot.readOnly}
					onUpdate={(changes) => run(() => controller.actions.metadata.update(changes))}
				/>
			</React.Suspense>
		);
	}
	if (panelId === 'clock') {
		return <ClockPanel controller={controller} snapshot={snapshot} copy={copy} run={run} />;
	}
	if (panelId === 'project-bin') {
		return (
			<ProjectBinPanel
				controller={controller}
				snapshot={snapshot}
				copy={copy}
				locale={locale}
				fileService={fileService} confirmFileSizeWarning={confirmFileSizeWarning} importRoutedFiles={importRoutedFiles}
				run={run}
				blocked={blocked}
			/>
		);
	}
	if (panelId === 'video-preview') {
		return <VideoPreviewPanel controller={controller} snapshot={snapshot} copy={copy} run={run} />;
	}
	if (panelId === 'source-monitor') {
		const showAudio = productId === 'soundscaper' || (!sourceMonitorPresentation?.picturePreferred
			&& project?.clips.some(clip => clip.id === snapshot.selectedClipId && clip.kind === 'audio'));
		if (showAudio) {
			return <React.Suspense fallback={<LazyInspectorFallback copy={copy} />}><AudioSourceMonitorPanel
				controller={controller} snapshot={snapshot} runtimeProject={runtimeProject} copy={copy} panelActive={panelActive} run={run} /></React.Suspense>;
		}
		return (
			<SourceMonitorPanel panelActive={panelActive}
				controller={controller}
				snapshot={snapshot}
				copy={copy}
				run={run}
				blocked={blocked}
			/>
		);
	}
	if (panelId === 'analysis') {
		return <React.Suspense fallback={<LazyInspectorFallback copy={copy} />}>
			<RealtimeAnalysisPanel controller={controller} copy={copy} settings={playbackMeterSettings} active={panelActive} projectId={snapshot.project?.id ?? null} snapshot={snapshot} fileService={fileService} />
		</React.Suspense>;
	}
	if (panelId === 'history') {
		const undoEntries = snapshot.history?.undoEntries || [];
		const redoEntries = snapshot.history?.redoEntries || [];
		return (
			<>
				<div className="kw-audio-editor__panel-actions-inline">
					<Button variant="secondary" disabled={blocked || snapshot.readOnly || !snapshot.history?.canUndo} onClick={() => run(() => controller.actions.edit.undo())}>{copy.undo}</Button>
					<Button variant="secondary" disabled={blocked || snapshot.readOnly || !snapshot.history?.canRedo} onClick={() => run(() => controller.actions.edit.redo())}>{copy.redo}</Button>
				</div>
				{!undoEntries.length && !redoEntries.length
					? <p className="kw-audio-editor__panel-empty">{copy.historyEmpty}</p>
					: <ol className="kw-audio-editor__panel-list" data-history-list>
						{undoEntries.map((entry, index) => <li key={`undo-${index}`}>{historyCommandLabel(copy, entry)}</li>)}
						{redoEntries.map((entry, index) => <li key={`redo-${index}`} data-redo="true">{copy.redo}: {historyCommandLabel(copy, entry)}</li>)}
					</ol>}
			</>
		);
	}
	if (panelId === 'labels') {
		if (!project) return <LazyInspectorFallback copy={copy} />;
		const labelInput = { sampleRate: project.sampleRate, tempoMap: project.tempoMap, tracks: project.tracks || [], clips: [] };
		const labelProject = runtimeProject || resolveRuntimeProjectProjection(labelInput);
		const labelTracks = (labelProject.tracks || []).filter((track) => track.type === 'label');
		const labels = labelTracks.flatMap((track) => (track.labels || []).map((label) => ({
			...label,
			frameRate: audioEditorTrackFrameRate(project, track.id),
			trackId: track.id,
			trackName: track.name,
			locked: track.locked === true,
		})));
		const targetTrack = labelTracks.find((track) => track.id === snapshot.selectedTrackId);
		return <LabelManagerList key={editorProjectEditSessionKey(controller, project.id)} projectId={project.id} labels={labels} sampleRate={project.sampleRate}
			controller={controller} copy={copy} disabled={snapshot.readOnly || blocked} addDisabled={targetTrack?.locked === true} run={run}
			onAdd={() => run(() => controller.actions.labels.add(targetTrack?.id || null, {
				title: publishedCopyFor(copy).newLabel || publishedCopyFor(copy).untitledLabel,
			}))} />;
	}
	if (panelId === 'markers') {
		return (
			<TimelineAnnotationWorkspacePanel
				controller={controller}
				snapshot={snapshot}
				copy={copy}
				locale={locale}
				run={run}
				openSurface={openSurface}
			/>
		);
	}
	if (panelId === 'effects') {
		const selectedTrack = project?.tracks.find((track) => track.id === snapshot.selectedTrackId && track.type === 'audio');
		const scope = effectsPanelTarget?.scope || 'track';
		const targetId = scope === 'track'
			? selectedTrack?.id || null
			: effectsPanelTarget?.trackId || null;
		return <DockedEffectsPanel
			host={dock}
			panelActive={panelActive}
			isOpen
			controller={controller}
			snapshot={snapshot}
			copy={copy}
			locale={locale}
			fileService={fileService}
			trackId={targetId}
			scope={scope}
			layout="docked"
			onClose={() => undefined}
			selectedEffect={null}
			onSelectedEffectChange={(selectedEffect) => {
				if (!selectedEffect) return;
				onEffectWindowChange?.({
					trackId: selectedEffect.scope === 'master' ? null : targetId,
					scope: selectedEffect.scope,
					selectedEffect,
				});
			}}
			renderDialogs={false}
		/>;
	}
	if (panelId === 'mixer') {
		return <AudioEditorMixerPanel controller={controller} snapshot={snapshot} productId={productId} capabilities={capabilities} copy={copy} run={run} showArmControls={showArmControls} displayAudioSupported={displayAudioSupported} onOpenEffects={onOpenEffects} onRoutingGraphGesture={onRoutingGraphGesture} onRoutingParameterGesture={onRoutingParameterGesture} />;
	}
	return null;
}

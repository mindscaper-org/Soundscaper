/* SPDX-License-Identifier: AGPL-3.0-only */

import { materializeSnapshotValue } from './internal/snapshots/published-snapshot-value.ts';
import { currentScapeArchiveManifest } from './internal/scape/scape-archive-manifest-action.ts';
import { normalizePlayAtSpeedRate } from '../../engine/buffer-math.ts';
import { projectFeatureAffectedObjects } from '../../project-feature-affected-objects.ts';
import type { ProjectFeatureRequirementsReport } from '../../project-feature-requirements.ts';
import type { MacroScriptRecord } from '../../macro-script-library.ts';
import type { ProjectBinPreview } from '../import/project-bin-types.ts';
import type { EditorStoreStatus } from '../../storage/status.ts';
import type { StorageCapacitySnapshot } from '../shared/storage-capacity-service.ts';
import { documentProjectViews } from './internal/snapshots/document-project-views.ts';
import { createDocumentRecordingInputSnapshot } from './internal/snapshots/document-recording-input-snapshot.ts';
import type { EffectMacroLibraryState } from '../effects/effect-macro-library-service.ts';
import type { SoundActivationPolicySnapshot } from '../recording/sound-activation-policy-service.ts';
import type { TakeCyclePendingOpenRecovery } from '../recording/take-cycle-capture-orchestrator.ts';
import type { FramescaperCaptureSessionSnapshot } from '../capture/framescaper-capture-session-types.ts';
import type { FramescaperWebVcrUiSnapshot } from '../capture/framescaper-web-vcr-controller-types.ts';
import { inheritTrackFolderMediaStateProjectionV12 } from '../../track-folder-media-runtime.ts';
import { rememberDeliveryReportOrigin } from '../../delivery-report-origin.ts';
import { hasLockedClipboardPasteTarget } from '../../clipboard-paste-targets.ts';
import { isRecord, labelClipboardTarget, selectedLabelsForProject, type SelectedLabelState } from '../../label-clipboard-selection.ts';

const VIDEO_PREVIEW_PROJECTS = new WeakMap<object, object>();
const PUBLISHED_PROJECTS = new WeakMap<object, object>();
const PUBLISHED_PREFERENCES = new WeakMap<object, object>();
const PUBLISHED_PROJECT_LISTS = new WeakMap<object, object>();
const PUBLISHED_LIBRARIES = new WeakMap<object, object>();
const EMPTY_SCRIPTS = Object.freeze([]);

interface SnapshotSelection extends Readonly<Record<string, unknown>> {
	readonly startFrame: number;
	readonly endFrame: number;
}

export interface SnapshotProject extends Readonly<Record<string, unknown>> {
	readonly id: string;
	readonly selection?: SnapshotSelection | null;
	readonly tracks?: readonly Readonly<{ id: string; type?: string; displayMode?: string; locked?: unknown }>[];
}

interface SnapshotProjectSummary extends Readonly<Record<string, unknown>> {
	readonly id: string;
}

interface SnapshotHistory {
	readonly undoStack: readonly unknown[];
	readonly redoStack: readonly unknown[];
}

interface SelectionEffectTypeDefinition {
	readonly defaults?: Readonly<Record<string, unknown>>;
	readonly params?: Readonly<Record<string, unknown>>;
	readonly requiresControlTrack?: boolean;
	readonly requiresNoiseProfile?: boolean;
}

export function createSelectionEffectTypeSnapshot(
	type: string,
	label: string,
	definition: SelectionEffectTypeDefinition,
): Readonly<{ type: string; label: string; hasSettings: boolean }> {
	const hasSettings = Boolean(
		Object.keys(definition.params ?? {}).length
		|| Object.keys(definition.defaults ?? {}).length
		|| definition.requiresControlTrack
		|| definition.requiresNoiseProfile,
	);
	return Object.freeze({ type, label, hasSettings });
}

interface SnapshotPreferences extends Readonly<Record<string, unknown>> {
	readonly saving?: import('../../saving-preferences.ts').SavingPreferences;
	readonly temporaryData?: import('../../saving-preferences.ts').TemporaryDataPreferences;
	readonly playback?: Readonly<{ playAtSpeedMode?: string }>;
	readonly recording: Readonly<{ retainInputs: boolean }>;
}

interface TimedRecordingSnapshot {
	readonly startTimeMs: number;
	readonly options: Readonly<{ trackId?: string; endTimeMs?: number }>;
}

interface ProjectTabSnapshot {
	readonly projectId: string;
	readonly title: string;
	readonly dirty: boolean;
	readonly readOnly: boolean;
}

interface CurrentTabMetadata {
	readonly aup4CompatibilityReport?: unknown;
	readonly aup4CompatibilityReportDismissed?: boolean;
	readonly featureRequirementsReport?: unknown;
	readonly featureRequirementsReadOnly?: boolean;
	readonly featureRequirementsAudioEffectPlaybackBypass?: unknown;
	readonly featureRequirementsAudioRenderedFallback?: unknown;
	readonly featureRequirementsVideoEffectPlaybackBypass?: unknown;
	readonly featureRequirementsVideoRenderedFallback?: unknown;
	readonly trackChannelHeightRatios?: unknown;
}

export interface EditorDocumentSnapshotState extends Readonly<SelectedLabelState> {
	readonly phase: string;
	readonly projects: readonly SnapshotProjectSummary[];
	readonly recentProjectIds: readonly string[];
	readonly preferences: SnapshotPreferences;
	readonly preferencesReadOnly: boolean;
	readonly selectedTrackId: string | null;
	readonly selectedClipId: string | null;
	readonly selectedAnnotationId: string | null;
	readonly transportState: string;
	readonly projectBinPreview: Readonly<ProjectBinPreview> | null;
	readonly playAtSpeedRate: number;
	readonly playAtSpeedAbort: unknown;
	readonly readOnly: boolean;
	readonly projectLock: Readonly<{ readOnly?: boolean }> | null;
	readonly projectActivationPending: boolean;
	readonly projectAdministrationPending?: boolean;
	readonly importing: boolean;
	readonly recordingStarting: boolean;
	readonly recordingAdmissionPending?: boolean;
	readonly timedRecordingPreparing: boolean;
	readonly timedRecording: TimedRecordingSnapshot | null;
	readonly activeTimedRecording: TimedRecordingSnapshot | null;
	readonly timedRecordingCancelling: boolean;
	readonly recorder: unknown;
	readonly recordingKind: 'ordinary' | 'sound-activated' | 'take-cycle' | null;
	readonly takeCycleRecovery: TakeCyclePendingOpenRecovery | null;
	readonly projectRecovery?: Readonly<{ projectId: string; message: string; requestId: number }> | null;
	readonly recordingPreview: unknown;
	readonly recordingPreviews: readonly unknown[];
	readonly recordingDevices: readonly unknown[];
	readonly recordingRouting: Readonly<{
		readonly routes: unknown;
		readonly offsets: unknown;
	}>;
	readonly recordingRouteHealth: Readonly<Record<string, unknown>>;
	readonly recordingPoolSources: readonly unknown[];
	readonly audacityEffectProcessing: boolean;
	readonly exportAbort: unknown;
	readonly timelineView: string;
	readonly showRms: boolean;
	readonly showVerticalRulers: boolean;
	readonly scrollViewToPlayhead: boolean;
	readonly pinnedPlayhead: boolean;
	readonly playbackOnRulerClick: boolean;
	readonly pixelsPerSecond: number;
	readonly timelineViewportWidth: number;
	readonly timelineWidth: number;
	readonly autoFitTrackHeight: boolean;
	readonly sampleEditMode: unknown;
	readonly sampleEditProcessing: boolean;
	readonly history: SnapshotHistory | null;
	readonly clipboard: unknown;
	readonly status: Readonly<{ message: string; state: string; localization?: import('../../../i18n/presentation-message.ts').LocalizedPresentationMessage }>;
	readonly deliveryReport?: unknown;
	readonly videoDeliveryPreviewCanvas?: unknown;
	readonly saveState: string;
	readonly storageEstimate: Readonly<StorageCapacitySnapshot>;
	readonly analysisResult: unknown;
	readonly analysisVisuals: unknown;
	readonly analysisReport: unknown;
	readonly analysisProcessing: boolean;
	readonly exportProgress: number;
	readonly exportOutput: unknown;
	readonly effectClipboard: unknown;
	readonly readSourceSelectionFrames?: (() => number | null) | null;
	readonly audacityEffectType: string;
	readonly audacityControlTrackId: string | null;
	readonly audacityNoiseProfile: unknown;
	readonly lastAudacityEffect: unknown;
	readonly lastGeneratorRequest?: unknown;
	readonly lastAnalysisRequest?: unknown;
	readonly audacityPreviewSource: unknown;
	readonly effectPresets: unknown;
	readonly effectMacros: EffectMacroLibraryState;
	readonly macroScripts?: Readonly<{ scripts: readonly MacroScriptRecord[] }>;
	readonly nyquistAbort: unknown;
	readonly nyquistResult: unknown;
	readonly monitoring: boolean;
	readonly microphoneMetering: boolean;
	readonly latencyOffsetMs: number;
	readonly recordingPaused: boolean;
	readonly leadInRecording: boolean;
	readonly leadInDurationSeconds?: number | null;
	readonly lastRecordingPunch?: import('../recording/recording-state.ts').RecordingPunchTarget | null;
	readonly metronomeEnabled: boolean;
	readonly recordingInputGain: number;
	readonly selectionFollowsLoop: boolean;
	readonly missingSourceIds: ReadonlySet<string>;
	readonly disposed: boolean;
}

export interface EditorDocumentSnapshotRuntime<Project extends SnapshotProject> {
	readonly state: EditorDocumentSnapshotState;
	readonly product: unknown;
	readonly productId: string;
	readonly capabilities: unknown;
	readonly locale: string;
	getCurrentProject(): Project | null;
	projectForPlayback(project: Project): Project;
	getProjectTabs(): readonly ProjectTabSnapshot[];
	getCurrentTabMetadata(projectId: string): CurrentTabMetadata;
	recordingPreviewSnapshot(preview: unknown): unknown;
	getAudioDevicesSnapshot(): unknown;
	getSoundActivationSnapshot(): SoundActivationPolicySnapshot;
	sampleEditingAvailable(): boolean;
	canUndo(history: SnapshotHistory): boolean;
	canRedo(history: SnapshotHistory): boolean;
	historyEntrySummary(entry: unknown): unknown;
	getStorageStatus(): EditorStoreStatus;
	getRackEffectTypes(): readonly unknown[];
	getVideoEffectTypes(): readonly unknown[];
	getVideoNavigationSnapshot?(): unknown;
	getFramescaperCaptureSnapshot?(): Readonly<FramescaperCaptureSessionSnapshot> | null;
	getFramescaperWebVcrSnapshot?(): Readonly<FramescaperWebVcrUiSnapshot> | null;
	getSelectionEffectTypes(): readonly unknown[];
	getSelectionEffectParams(): unknown;
	getSelectionEffectDefinition(): unknown;
	getEffectPresets(): readonly unknown[];
}

/** Assemble the immutable, UI-facing document snapshot from explicit ports. */
export function createEditorDocumentSnapshot<Project extends SnapshotProject>(
	runtime: EditorDocumentSnapshotRuntime<Project>,
) {
	const { state } = runtime;
	const currentProject = runtime.getCurrentProject();
	if (currentProject) rememberDeliveryReportOrigin(state.deliveryReport, currentProject.title);
	const currentTabMetadata = currentProject
		? runtime.getCurrentTabMetadata(currentProject.id)
		: {};
	const publishedProject = currentProject ? publishProjectView(currentProject) : null;
	const derived = documentProjectViews(currentProject, publishedProject);
	const previewProject = resolveVideoPreviewProject(runtime, currentProject);
	const videoPreviewProject = previewProject ? publishProjectView(previewProject) : null;
	const selection = publishedProject?.selection
		&& publishedProject.selection.endFrame > publishedProject.selection.startFrame
		? publishedProject.selection
		: null;
	const projects = publishStableValue(state.projects, PUBLISHED_PROJECT_LISTS);
	const projectTabs = runtime.getProjectTabs();
	const tabTitles = new Map(projectTabs.map((tab) => [tab.projectId, tab.title]));
	const history = state.history;
	return Object.freeze({
		product: runtime.product,
		productId: runtime.productId,
		capabilities: runtime.capabilities,
		ready: state.phase === 'ready',
		phase: state.phase,
		headless: true,
		locale: runtime.locale,
		project: publishedProject,
		videoPreviewProject,
		videoNavigation: runtime.getVideoNavigationSnapshot?.() ?? null,
		capture: runtime.getFramescaperCaptureSnapshot?.() ?? null,
		webVcr: runtime.getFramescaperWebVcrSnapshot?.() ?? null,
		projects,
		recentProjects: Object.freeze(state.recentProjectIds
			.map((projectId) => {
				const summary = projects.find((candidate) => candidate.id === projectId);
				const title = tabTitles.get(projectId);
				return summary && title !== undefined && title !== summary.title ? Object.freeze({ ...summary, title }) : summary;
			})
			.filter((candidate): candidate is SnapshotProjectSummary => Boolean(candidate))),
		projectTabs: Object.freeze(projectTabs.map((tab) => Object.freeze({
			id: tab.projectId,
			title: tab.title,
			dirty: tab.dirty,
			readOnly: tab.readOnly,
		}))),
		preferences: publishStableValue(state.preferences, PUBLISHED_PREFERENCES),
		preferencesReadOnly: state.preferencesReadOnly,
		selectedTrackId: state.selectedTrackId,
		selectedClipId: state.selectedClipId,
		selectedAnnotationId: state.selectedAnnotationId,
		selectedLabels: Object.freeze(selectedLabelsForProject(currentProject, state).map(ref => Object.freeze({ ...ref }))),
		...derived,
		selection,
		transportState: state.transportState,
		projectBinPreview: state.projectBinPreview
			? Object.freeze({ ...state.projectBinPreview })
			: null,
		playbackOptions: Object.freeze({
			rate: normalizePlayAtSpeedRate(state.playAtSpeedRate, state.preferences.playback?.playAtSpeedMode === 'staffpad'),
			mode: state.preferences.playback?.playAtSpeedMode || 'naive',
			preparing: Boolean(state.playAtSpeedAbort),
		}),
		readOnly: state.readOnly,
		lockReadOnly: Boolean(state.projectLock?.readOnly),
		projectActivationPending: state.projectActivationPending,
		projectAdministrationPending: Boolean(state.projectAdministrationPending),
		importing: state.importing,
		recordingStarting: state.recordingStarting || Boolean(state.recordingAdmissionPending),
		recordingScheduling: state.timedRecordingPreparing || state.timedRecordingCancelling,
		scheduledRecording: state.timedRecording
			? Object.freeze({
				startTimeMs: state.timedRecording.startTimeMs,
				startTime: new Date(state.timedRecording.startTimeMs).toISOString(),
				...(state.timedRecording.options.endTimeMs !== undefined ? {
					endTimeMs: state.timedRecording.options.endTimeMs,
					endTime: new Date(state.timedRecording.options.endTimeMs).toISOString(),
				} : {}),
				trackId: state.timedRecording.options.trackId || null,
			})
			: null,
		activeTimedRecording: state.activeTimedRecording
			? Object.freeze({
				startTimeMs: state.activeTimedRecording.startTimeMs,
				...(state.activeTimedRecording.options.endTimeMs !== undefined ? {
					endTimeMs: state.activeTimedRecording.options.endTimeMs,
				} : {}),
			})
			: null,
		recording: Boolean(state.recorder && !state.timedRecording && !state.timedRecordingCancelling),
		recordingKind: state.recordingKind,
		takeCycleRecovery: state.takeCycleRecovery,
		projectRecovery: state.projectRecovery ?? null,
		recordingPreview: runtime.recordingPreviewSnapshot(state.recordingPreview),
		recordingPreviews: Object.freeze(state.recordingPreviews
			.map(runtime.recordingPreviewSnapshot)
			.filter(Boolean)),
		recordingInputs: createDocumentRecordingInputSnapshot(
			state,
			runtime.getSoundActivationSnapshot(),
		),
		audioDevices: runtime.getAudioDevicesSnapshot(),
		processingEffect: state.audacityEffectProcessing,
		exporting: Boolean(state.exportAbort),
		timeline: Object.freeze({
			view: derived.spectralDisplay ?? state.timelineView,
			showRms: state.showRms,
			showVerticalRulers: state.showVerticalRulers,
			scrollViewToPlayhead: state.scrollViewToPlayhead,
			pinnedPlayhead: state.pinnedPlayhead,
			playbackOnRulerClick: state.playbackOnRulerClick,
			pixelsPerSecond: state.pixelsPerSecond,
			viewportWidth: state.timelineViewportWidth,
			width: state.timelineWidth,
			autoFitTrackHeight: state.autoFitTrackHeight,
			trackChannelHeightRatios: snapshotTrackChannelHeightRatios(
				currentProject,
				currentTabMetadata.trackChannelHeightRatios,
			),
		}),
		sampleEdit: Object.freeze({
			available: runtime.sampleEditingAvailable(),
			mode: state.sampleEditMode,
			processing: state.sampleEditProcessing,
		}),
		history: Object.freeze({
			canUndo: Boolean(history && runtime.canUndo(history)),
			canRedo: Boolean(history && runtime.canRedo(history)),
			hasClipboard: Boolean(state.clipboard),
			pasteTargetLocked: isRecord(state.clipboard) && state.clipboard.schemaVersion === 7
				? labelClipboardTarget(currentProject, state.selectedTrackId)?.locked === true
				: hasLockedClipboardPasteTarget(currentProject, state.clipboard, state.selectedTrackId),
			undoEntries: Object.freeze((history?.undoStack || []).slice(-20).reverse()
				.map(runtime.historyEntrySummary)),
			redoEntries: Object.freeze((history?.redoStack || []).slice(-20).reverse()
				.map(runtime.historyEntrySummary)),
		}),
		status: Object.freeze({ ...state.status }),
		save: Object.freeze({ state: state.saveState }),
		aup4Compatibility: currentTabMetadata.aup4CompatibilityReport
			? Object.freeze({
				report: currentTabMetadata.aup4CompatibilityReport,
				dismissed: Boolean(currentTabMetadata.aup4CompatibilityReportDismissed),
			})
			: null,
		deliveryReport: state.deliveryReport ?? null,
		// Beside the delivery report, and for the same reason: the save path spends a
		// full re-read of the archive to produce these checksums, and the menu entry
		// that saves them is enabled from the snapshot. Leaving it out of the
		// snapshot left the entry disabled for the whole session.
		archiveManifest: currentScapeArchiveManifest(state, currentProject?.id),
		videoDeliveryPreviewCanvas: state.videoDeliveryPreviewCanvas ?? null,
		featureRequirementsCompatibility: currentTabMetadata.featureRequirementsReport ?? null,
		featureRequirementsReadOnly: Boolean(currentTabMetadata.featureRequirementsReadOnly),
		// Derived from the live project rather than activation-time metadata, so the
		// affected-object list stays correct after edits. Availability is fixed by the
		// runtime; only the set of affected objects changes as the project is edited.
		featureRequirementsAffectedObjects: currentProject
			? projectFeatureAffectedObjects(
				currentProject,
				(currentTabMetadata.featureRequirementsReport ?? null) as
					ProjectFeatureRequirementsReport | null,
			)
			: null,
		audioEffectPlaybackBypass: currentTabMetadata.featureRequirementsAudioEffectPlaybackBypass ?? null,
		audioRenderedFallback: currentTabMetadata.featureRequirementsAudioRenderedFallback ?? null,
		videoEffectPlaybackBypass: currentTabMetadata.featureRequirementsVideoEffectPlaybackBypass ?? null,
		videoRenderedFallback: currentTabMetadata.featureRequirementsVideoRenderedFallback ?? null,
		storage: Object.freeze({ ...state.storageEstimate, ...runtime.getStorageStatus() }),
		analysis: state.analysisResult,
		analysisVisuals: state.analysisVisuals,
		analysisReport: state.analysisReport,
		analysisProcessing: state.analysisProcessing,
		analysisRepeatable: Boolean(state.lastAnalysisRequest),
		lastAnalysisRequest: state.lastAnalysisRequest ?? null,
		export: Object.freeze({ progress: state.exportProgress, output: state.exportOutput }),
		effects: Object.freeze({
			sourceSelectionFrames: currentProject ? state.readSourceSelectionFrames?.() ?? null : null,
			rackTypes: Object.freeze(runtime.getRackEffectTypes()),
			videoTypes: Object.freeze(runtime.getVideoEffectTypes()),
			hasStackClipboard: state.effectClipboard !== null,
			selectionTypes: Object.freeze(runtime.getSelectionEffectTypes()),
			selectionType: state.audacityEffectType,
			selectionParams: runtime.getSelectionEffectParams(),
			selectionDefinition: runtime.getSelectionEffectDefinition(),
			controlTrackId: state.audacityControlTrackId,
			noiseProfileReady: Boolean(state.audacityNoiseProfile),
			canRepeatLast: Boolean(state.lastAudacityEffect),
			lastSelectionType: lastSelectionEffectType(state.lastAudacityEffect),
			previewing: Boolean(state.audacityPreviewSource),
			presets: publishStableValue(runtime.getEffectPresets(), PUBLISHED_LIBRARIES),
		}),
		macros: Object.freeze({
			library: publishStableValue(state.effectMacros.macros, PUBLISHED_LIBRARIES),
			scripts: publishStableValue(state.macroScripts?.scripts ?? EMPTY_SCRIPTS, PUBLISHED_LIBRARIES),
		}),
		generators: Object.freeze({ canRepeatLast: Boolean(state.lastGeneratorRequest) }),
		nyquist: Object.freeze({
			processing: Boolean(state.nyquistAbort),
			result: materializeSnapshotValue(state.nyquistResult),
		}),
		monitor: Object.freeze({
			enabled: state.monitoring,
			metering: state.microphoneMetering,
			latencyOffsetMs: state.latencyOffsetMs,
		}),
		recordingOptions: Object.freeze({
			paused: state.recordingPaused,
			leadIn: state.leadInRecording,
			leadInDurationSeconds: state.leadInDurationSeconds ?? null,
			canPunchAgain: state.lastRecordingPunch?.projectId === currentProject?.id && state.lastRecordingPunch?.trackIds.every(id => currentProject?.tracks?.some(track => track.id === id && track.type === 'audio' && track.locked !== true)) === true,
			metronome: state.metronomeEnabled,
			inputGain: state.recordingInputGain,
		}),
		loopOptions: Object.freeze({ selectionFollows: state.selectionFollowsLoop }),
		missingSourceIds: Object.freeze([...state.missingSourceIds]),
		disposed: state.disposed,
	});
}

/** Replacement based state keeps one detached UI identity across unrelated publishes. */
export function publishProjectView<Project extends object>(project: Project): Project {
	const published = PUBLISHED_PROJECTS.get(project);
	if (published) return published as Project;
	const detached = materializeSnapshotValue(project, new WeakMap<object, object>(), true);
	const trusted = inheritTrackFolderMediaStateProjectionV12(project, detached);
	PUBLISHED_PROJECTS.set(project, trusted);
	return trusted;
}

function publishStableValue<Value extends object>(value: Value, cache: WeakMap<object, object>): Value {
	const published = cache.get(value);
	if (published) return published as Value;
	const detached = materializeSnapshotValue(value, new WeakMap<object, object>(), true);
	cache.set(value, detached);
	return detached;
}

function lastSelectionEffectType(value: unknown): string | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const type = (value as Readonly<{ type?: unknown }>).type;
	return typeof type === 'string' && type ? type : null;
}

function snapshotTrackChannelHeightRatios(
	project: SnapshotProject | null,
	value: unknown,
): Readonly<Record<string, number>> {
	if (!project?.tracks || !value || typeof value !== 'object' || Array.isArray(value)) {
		return Object.freeze({});
	}
	const trackIds = new Set(project.tracks.map(({ id }) => id));
	return Object.freeze(Object.fromEntries(Object.entries(value).filter(([trackId, ratio]) => (
		trackIds.has(trackId) && typeof ratio === 'number' && Number.isFinite(ratio)
		&& ratio > 0 && ratio < 1
	))));
}

/**
 * The preview composites what the runtime delivers: a multicamera angle or a
 * rendered fallback exists only in the projection, never in the canonical
 * document. One memoized projection per document keeps the compositor's
 * identity-keyed caches valid, and a projection the runtime refuses leaves the
 * canonical document published instead of failing every snapshot.
 */
function resolveVideoPreviewProject<Project extends SnapshotProject>(
	runtime: EditorDocumentSnapshotRuntime<Project>,
	project: Project | null,
): Project | null {
	if (!project) return null;
	const cached = VIDEO_PREVIEW_PROJECTS.get(project);
	if (cached) return cached as Project;
	let projected: Project;
	try {
		projected = runtime.projectForPlayback(project);
	} catch {
		projected = project;
	}
	VIDEO_PREVIEW_PROJECTS.set(project, projected);
	return projected;
}

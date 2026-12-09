/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AudioEditorCommandPayloads } from '../../../commands/protocol.ts';
import type { EnginePlayAtSpeedOptions, EnginePublicApi } from '../../../engine/public-api.ts';
import type { calculateAudioEditorMetronomeSchedule } from '../transport-model.ts';
import type { ControllerTransportState } from '../transport-state.ts';

export interface TransportLoop {
	readonly enabled?: boolean;
	readonly startFrame: number;
	readonly endFrame: number;
}

type TransportSelectionDetails = Pick<AudioEditorCommandPayloads['selection/set'], 'trackIds' | 'clipIds' | 'frequencyRange'>;

export interface TransportSelection extends TransportSelectionDetails {
	readonly startFrame: number;
	readonly endFrame: number;
	readonly annotationIds?: readonly string[];
}

/** What the transport reads from the active document. */
export interface TransportProject {
	readonly sampleRate?: number;
	readonly loop?: TransportLoop | null;
	readonly selection?: TransportSelection | null;
	readonly tempo?: Readonly<{ readonly bpm?: unknown; readonly timeSignature?: unknown }>;
	readonly tempoMap?: unknown;
	readonly signatureMap?: unknown;
}

export type TransportEngine = Pick<EnginePublicApi,
	| 'getAudioContext' | 'getPlaybackAudibleStartTime' | 'getPositionFrames' | 'getState'
	| 'pause' | 'play' | 'playAtSpeed' | 'playCutPreview'
	| 'seek' | 'setLoop' | 'setPlayRange' | 'setPlaybackFrequencyRange' | 'stop'
> & Partial<Pick<EnginePublicApi, 'getPlaybackDestination' | 'getCutPreviewSegments' | 'scrub' | 'endScrub'>>;

export interface TransportServiceState extends Pick<ControllerTransportState,
	| 'metronomeAnchor' | 'metronomeEnabled' | 'metronomePending' | 'metronomeTimer'
	| 'playAtSpeedAbort' | 'playAtSpeedGeneration' | 'playAtSpeedRate'
	| 'selectionFollowsLoop' | 'transportState'
> {
	readonly disposed: boolean;
	readonly preferences: Readonly<{ readonly playback?: Readonly<{ readonly playAtSpeedMode?: unknown }> }>;
	readonly projectBinPreview: unknown;
	readonly recorder: unknown;
	readonly recordingTransportRate?: number;
	readonly recordingStarting: boolean;
	readonly recordingStartPromise?: Promise<unknown> | null;
	readonly recordingAdmissionPending?: boolean;
	readonly selectedClipId: string | null;
	readonly timedRecording: unknown;
	readonly timedRecordingPreparing: boolean;
}

export interface TransportCopy {
	readonly ready: string;
	readonly localSourcesMissing: string;
	readonly playAtSpeedPreparing: string;
	readonly playAtSpeedPlaying: string;
	readonly timeSelectionRequired: string;
	readonly spectralSelectionRequired: string;
	readonly timelineFramesFinite: string;
}

export type TransportLoopCommand = Readonly<{
	readonly type: 'loop/set';
	readonly enabled?: boolean;
	readonly startFrame: number;
	readonly endFrame: number;
}>;
export type TransportCommand = TransportLoopCommand | Readonly<{
	readonly type: 'batch';
	readonly commands: readonly unknown[];
}>;

export interface TransportServiceRuntime<Project extends TransportProject = TransportProject> {
	readonly AUDIO_EDITOR_SAMPLE_RATE: number;
	readonly abortError: () => Error;
	readonly activeSelection: () => TransportSelection | null;
	readonly assertPlayAtSpeedStaffPadMemorySafe: (
		durationFrames: number,
		sampleRate: number,
		playbackRate: number,
	) => unknown;
	readonly beginPlaybackCachePreparation: (
		project: Project,
		options?: Readonly<{ readonly abortController?: AbortController }>,
	) => Promise<unknown>;
	readonly calculateAudioEditorMetronomeSchedule: typeof calculateAudioEditorMetronomeSchedule;
	readonly cancelPlaybackCachePreparation: () => unknown;
	readonly playbackCachePreparationPending: () => boolean;
	readonly cancelTimedRecording: () => unknown;
	/** Commit loop metadata; engine.setLoop owns its playback synchronization. */
	readonly commit: (
		command: TransportCommand,
		selection?: Readonly<{ readonly selectTrackId?: string | null; readonly selectClipId?: string | null }>,
		options?: Readonly<{ readonly skipPlaybackEngine?: boolean }>,
	) => Project & Readonly<{ readonly loop: TransportLoop }>;
	readonly copy: TransportCopy;
	readonly editorTimelineDurationFrames: (project: Project | null, sampleRate: number) => number;
	readonly engine: TransportEngine;
	readonly formatPlaybackRate: (rate: number) => string;
	readonly hasMissingTimelineSources: () => boolean;
	readonly persistSetting: (key: string, value: unknown) => Promise<unknown>;
	readonly playAtSpeedPitchPreserver: EnginePlayAtSpeedOptions['pitchPreserver'];
	readonly productSettingKey: (name: string) => string;
	readonly getProject: () => Project | null;
	readonly projectDurationFrames: (project: Project | null) => number;
	readonly publishDocumentSnapshot: () => void;
	readonly setSelection: (startFrame: number, endFrame: number) => unknown;
	readonly setExactSelection: (startFrame: number, endFrame: number, details?: TransportSelectionDetails) => unknown;
	readonly setStatus: (message: string, state?: 'info' | 'success' | 'error', localization?: import('../../../../i18n/presentation-message.ts').LocalizedPresentationMessage) => void;
	readonly startRecording: () => unknown;
	readonly state: TransportServiceState;
	readonly stopProjectBinPreview: () => PromiseLike<unknown> | unknown;
	readonly stopRecording: () => unknown;
	readonly throwIfAborted: (signal: AbortSignal | null | undefined) => void;
}

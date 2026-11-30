/* SPDX-License-Identifier: AGPL-3.0-only */

import type { NormalizedLoop, NormalizedPlayRange, PlanarPcm } from './buffer-math.ts';
import type { DynamicsAnalysisWindow } from './dynamics-analysis-telemetry.ts';
import type { EffectSpectrumMetadata } from './effect-rack.ts';
import type { PlaybackSpectrumSession } from './playback-spectrum.ts';
import type { ProjectGraphSelection } from './project-graph-selection.ts';
import type { AudioWarpRenderPathStatus } from '../audio-warp-runtime.ts';
import type { MidiClipData, MidiInstrument } from '../midi-model.ts';
import type { SessionLoudnessHistorySnapshot } from '../production-audio/loudness-history-session.ts';
import type { StripMeterSnapshot } from '../production-audio/strip-meter-session.ts';
import type { StereoScopePoint } from './engine-meter-reading.ts';
import type {
	EngineChunkSource,
	EngineLoop,
	EngineProject,
	EngineSourceResolver,
	UnknownRecord,
} from './types.ts';
import type {
	EngineNativeEffectPdcCommit,
	EngineNativeEffectPdcRevision,
} from './native-effect-pdc-control.ts';

export interface EngineAudioContext extends AudioContext {
	readonly sinkId?: string | Readonly<{ type: 'none' }>;
	setSinkId?(deviceId: string): Promise<void>;
}

export type EngineSourceBufferInput =
	| ReadonlyMap<unknown, AudioBuffer>
	| Readonly<Record<string, AudioBuffer>>;

export type EngineChunkSourceInput =
	| ReadonlyMap<unknown, EngineChunkSource | unknown>
	| Readonly<Record<string, EngineChunkSource | unknown>>;

export interface EngineLoadProjectOptions {
	/** Cancels an asynchronous project replacement before its audio-clock handoff. */
	readonly signal?: AbortSignal;
	/** The controller may replace its document while a candidate is still preparing. */
	readonly isCurrent?: () => boolean;
	readonly chunkSources?: EngineChunkSourceInput;
	readonly positionFrame?: number;
	/**
	 * Keeps the running loudness measurement — its integrated reading and any manual
	 * pause — across the load. `applyProject` sets it, because re-applying an edited
	 * project is not a new measurement session the way opening a project is.
	 */
	readonly preserveLoudnessMeasurement?: boolean;
	/**
	 * Pins the audio graph builder for the whole session. Omitted, the engine
	 * resolves it once from the loaded project and every scheduler, scrub and
	 * render call in that session compiles through the answer.
	 */
	readonly graph?: ProjectGraphSelection;
}

export interface EngineOutputDeviceState {
	readonly preferredDeviceId: string;
	readonly activeDeviceId: string;
	readonly supported: boolean;
	readonly error: unknown;
}

export interface EngineStateSnapshot {
	readonly state: string;
	readonly cutPreview?: boolean;
	readonly positionFrame: number;
	readonly durationFrames: number;
	readonly playbackStartFrame?: number | null;
	/** End of the scheduled run, including a bounded audition or retained tail. */
	readonly playbackEndFrame?: number | null;
	readonly loop: NormalizedLoop;
	readonly playbackRate: number;
	readonly playbackMode: 'normal' | 'naive' | 'staffpad' | 'audio-warp-exact';
}

export interface EngineCutPreviewSegment {
	readonly startFrame: number;
	readonly endFrame: number;
	readonly contextStartTime: number;
}

export interface EngineCutPreviewSelection {
	readonly startFrame: number;
	readonly endFrame: number;
	readonly trackIds?: readonly string[];
}

export interface EnginePlaybackFrequencyRange {
	readonly minimumFrequency: number;
	readonly maximumFrequency: number;
}

export interface EngineLoudnessMeasurementState {
	readonly manuallyPaused: boolean;
	readonly running: boolean;
	readonly error: unknown;
}

export interface EngineMeterReading {
	readonly peak: number;
	readonly rms: number;
	readonly dbfs: number;
	readonly loudness?: unknown;
	/** At most 128 log-spaced dBFS bins from an opt-in 4096-point analyser. */
	readonly spectrumDb?: readonly number[];
	readonly stereoCorrelation?: number | null;
	/** At most 64 bounded XY stereo samples for the channel-correlation meter. */
	readonly stereoScope?: readonly StereoScopePoint[];
}

export interface EngineMeterSnapshot {
	readonly master: EngineMeterReading;
	readonly tracks: Readonly<Record<string, EngineMeterReading>>;
	readonly groups: Readonly<Record<string, EngineMeterReading>>;
	readonly sends: Readonly<Record<string, EngineMeterReading>>;
	readonly productionMeters?: readonly StripMeterSnapshot[];
	readonly productionLoudnessHistory?: SessionLoudnessHistorySnapshot;
}

export interface EngineProgress {
	readonly frames?: number;
	readonly totalFrames?: number;
	readonly progress: number;
}

export type EnginePitchPreserver = (
	channels: readonly Float32Array[],
	sampleRate: number,
	playbackRate: number,
	options: Readonly<{
		signal: AbortSignal | null;
		onProgress: ((progress: EngineProgress) => void) | null;
	}>,
) => Promise<readonly (Float32Array | ArrayLike<number>)[]>;

export interface EnginePlayOptions {
	/** Leave the existing clocked lead for an accompanying audio-clock client. */
	readonly clockedStart?: boolean;
	readonly onBeforeStart?: import('./clocked-playback-start.ts').ClockedPlaybackStartHook;
}

export interface EngineMixerParameterPreview {
	/** Audition a live mixer fader override. Null releases it back to the current Edit. */
	previewMixerParameter(address: unknown, value: number | null): boolean;
}

export interface EngineRackEffectCommit {
	/** Keep the backend's project snapshot in sync after it adopts an audible preview. */
	requiresRackEffectProjectSync?(): boolean;
}

export interface EngineMidiNotePreview {
	prepareMidiNotePreview(instrument: MidiInstrument): void;
	renderMidiNotePreview(score: MidiClipData, instrument: MidiInstrument, sampleRate: number,
		frames: number, signal?: AbortSignal): Promise<readonly Float32Array[] | null>;
}

export interface EnginePlayAtSpeedOptions extends EnginePlayOptions {
	readonly preservePitch?: boolean;
	readonly pitchPreserver?: EnginePitchPreserver | null;
	readonly signal?: AbortSignal | null;
	readonly onProgress?: ((progress: EngineProgress) => void) | null;
}

export interface EngineScrubOptions {
	readonly durationMs?: number;
}

export type EngineEffectScope = 'clip' | 'track' | 'group' | 'send' | 'master';

export interface EngineEffectMessageOptions {
	readonly revision?: number;
	readonly transitionFrames?: number;
}

export interface EngineParametricEqPreview {
	readonly source: AudioBufferSourceNode;
	onended: ((event: Event) => void) | null;
	onerror: ((error: unknown) => void) | null;
	start(when?: number, offset?: number, duration?: number): void;
	stop(when?: number): void;
	configure(params: UnknownRecord): number | false;
	audition(bandId: string | null): number | false;
	readSpectrum(which: 'input' | 'output', target: Float32Array): EffectSpectrumMetadata | null;
	disconnect(): void;
}

export interface EngineRenderTimelineRange {
	readonly startFrame: number;
	readonly endFrame: number;
}

export interface EngineRenderMixOptions {
	/** At most two retained intervals, joined before effects while preserving their original automation clocks. */
	readonly joinedRanges?: readonly EngineRenderTimelineRange[];
	readonly startFrame?: number;
	readonly endFrame?: number;
	readonly includeTail?: boolean | number;
	readonly trackId?: unknown;
	readonly includeMaster?: boolean;
	readonly includeTrackPan?: boolean;
	readonly respectMuteSolo?: boolean;
	readonly outputFrames?: number | null;
	/** false isolates the range from earlier audio; numbers retain automatic effect history. */
	readonly preRollFrames?: number | false;
	readonly signal?: AbortSignal | null;
	readonly onProgress?: ((progress: EngineProgress) => void) | null;
}

export interface EnginePcmChunkMetadata {
	readonly frameOffset?: number;
	readonly sampleRate: number;
	readonly frames?: number;
}

export type EnginePcmChunkSink = (
	channels: readonly Float32Array[],
	metadata: EnginePcmChunkMetadata,
) => void | Promise<void>;

export interface EngineRealtimeRenderOptions extends EngineRenderMixOptions {
	/** Export may replace the live clock with bounded offline windows for admitted stateless graphs. */
	readonly preferBoundedOffline?: boolean;
	readonly sampleRate?: number;
	readonly chunkFrames?: number;
	readonly maximumPendingChunks?: number;
	readonly backpressureHighWaterChunks?: number;
	/** When false, keep the audio clock running; bounded capture and sink paths reject overflow. */
	readonly suspendForBackpressure?: boolean;
	readonly onChunk?: EnginePcmChunkSink;
}

export interface EngineRenderResult {
	readonly sampleRate: number;
	readonly channelCount: number;
	readonly frameCount: number;
	readonly chunkCount: number;
}

export type EnginePcmSink = EnginePcmChunkSink | Readonly<{ write: EnginePcmChunkSink }>;

export interface EngineRenderToSinkOptions extends Omit<EngineRealtimeRenderOptions, 'onChunk'> {
	readonly sink?: EnginePcmSink;
}

/** Public contract shared by the runtime host, constructor, and API registry. */
export interface EnginePublicApi {
	readonly sampleRate: number;
	/** The backend stages its own timeline media for playback and rendering. */
	readonly ownsTimelineAudio?: true;
	loadProject(project: EngineProject | null, sourceBuffers?: EngineSourceBufferInput, options?: EngineLoadProjectOptions): this;
	applyProject(project: EngineProject | null, sourceBuffers?: EngineSourceBufferInput, options?: EngineLoadProjectOptions): Promise<void>;
	setSourceResolver(sourceResolver?: EngineSourceResolver | null): this;
	setChunkSources(chunkSources?: EngineChunkSourceInput): this;
	/**
	 * Decodes encoded audio. `sampleRate` names the rate the file's own decoder
	 * emits, which pins the decode so the browser does not resample the result to
	 * the output device's rate; omit it to decode on the realtime context.
	 */
	decodeAudioData(
		data: ArrayBuffer | Blob,
		options?: Readonly<{ sampleRate?: number | null }>,
	): Promise<AudioBuffer>;
	/** Pass null to release the explicit clock and follow the project when the context is idle. */
	getAudioContext(options?: Readonly<{ resume?: boolean; sampleRate?: number | null }>): Promise<EngineAudioContext>;
	setOutputDevice(deviceId?: string): Promise<EngineOutputDeviceState>;
	getOutputDeviceState(): EngineOutputDeviceState;
	setPlaybackGain(gain: number): number;
	getPlaybackGain(): number;
	/** Set the listening preference and report whether the running backend supplies its own clicks. */
	setPlaybackMetronome?(enabled: boolean): boolean;
	/** Apply one existing live gain/pan target and adopt its static value without rebuilding processor history. */
	configureMixerParameter(address: unknown, value: number): boolean;
	/** Listening destination shared by transport and temporary audio auditions. */
	getPlaybackDestination(): AudioNode;
	/** Audition a band in device playback only; leaving playback retires it. */
	setPlaybackFrequencyRange(range: EnginePlaybackFrequencyRange | null): EnginePlaybackFrequencyRange | null;
	getAudioWarpRenderStatus(): Readonly<AudioWarpRenderPathStatus>;
	play(options?: EnginePlayOptions): Promise<void>;
	/** Audition the join around a selected gap without changing the project. */
	playCutPreview(selection: EngineCutPreviewSelection): Promise<void>;
	/** Original timeline intervals joined by the active cut audition, on its audio clock. */
	getCutPreviewSegments?(): readonly EngineCutPreviewSegment[] | null;
	playAtSpeed(rate: number, options?: EnginePlayAtSpeedOptions): Promise<void>;
	/** Resolves to the actual context start after asynchronous playback priming. */
	playAt(contextTime: number, fromFrame?: number, onBeforeStart?: import('./clocked-playback-start.ts').ClockedPlaybackStartHook): Promise<number>;
	/** Active graph delay, in AudioContext sample frames; zero when no graph is active. */
	getPlaybackGraphLatencyFrames(): number;
	/** Active playback's audible origin, in AudioContext seconds; null when playback is stopped. */
	getPlaybackAudibleStartTime(): number | null;
	requiresClockedRecordingResume?(): boolean;
	pause(): void;
	stop(): void;
	seek(frame: number): number;
	pauseLoudnessMeasurement(): EngineLoudnessMeasurementState;
	continueLoudnessMeasurement(): EngineLoudnessMeasurementState;
	resetLoudnessMeasurement(): EngineLoudnessMeasurementState;
	getLoudnessMeasurementState(): EngineLoudnessMeasurementState;
	scrub(frame: number, options?: EngineScrubOptions): Promise<number>;
	endScrub(): number;
	setLoop(loopOrEnabled: EngineLoop | boolean, startFrame?: number, endFrame?: number): NormalizedLoop;
	/** Bound the next run of playback to a range, or clear the bound with null. */
	setPlayRange(range: NormalizedPlayRange | null): NormalizedPlayRange | null;
	getPositionFrames(): number;
	getState(): EngineStateSnapshot;
	commitNativeEffectPdcRevision(request: EngineNativeEffectPdcRevision): EngineNativeEffectPdcCommit;
	subscribePosition(listener: (frame: number, durationFrames: number) => void): () => boolean | void;
	subscribeMeters(listener: (meter: EngineMeterSnapshot) => void): () => boolean | void;
	/** Hold the bounded live spectrum and stereo side taps while an Analysis panel is visible. */
	acquireLiveAnalysis(): () => void;
	/** Sample independent live track spectra until the visible plot releases them. */
	acquirePlaybackSpectrum(): PlaybackSpectrumSession;
	subscribeState(listener: (state: string) => void): () => boolean | void;
	subscribePlaybackErrors(listener: (error: unknown) => void): () => boolean | void;
	subscribeParametricEqErrors(listener: (error: unknown) => void): () => boolean | void;
	previewScheduledParameter(address: unknown, value: number): boolean;
	restoreScheduledAutomationLane(lane: unknown): boolean;
	configureRackEffect(scope: EngineEffectScope, targetId: unknown, effectId: string, params: UnknownRecord, options?: EngineEffectMessageOptions): number | false;
	configureParametricEq(scope: EngineEffectScope, targetId: unknown, effectId: string, params: UnknownRecord, options?: EngineEffectMessageOptions): number | false;
	auditionParametricEq(scope: EngineEffectScope, targetId: unknown, effectId: string, bandId?: string | null): number | false;
	resetParametricEq(scope: EngineEffectScope, targetId: unknown, effectId: string): number | false;
	readParametricEqSpectrum(scope: EngineEffectScope, targetId: unknown, effectId: string, which: 'input' | 'output', target: Float32Array): EffectSpectrumMetadata | null;
	/** Newest live reading from one dynamics effect, or null when it is not running. */
	readDynamicsAnalysis(scope: EngineEffectScope, targetId: unknown, effectId: string): DynamicsAnalysisWindow | null;
	createParametricEqPreview(buffer: AudioBuffer, params: UnknownRecord, options?: Readonly<{ effectId?: string }>): Promise<EngineParametricEqPreview>;
	renderMix(options?: EngineRenderMixOptions): Promise<AudioBuffer | PlanarPcm>;
	renderMixRealtime(options?: EngineRealtimeRenderOptions): Promise<EngineRenderResult>;
	renderMixToSink(options?: EngineRenderToSinkOptions): Promise<EngineRenderResult>;
	renderTrack(trackId: unknown, options?: EngineRenderMixOptions): Promise<AudioBuffer | PlanarPcm>;
	renderTrackToSink(trackId: unknown, options?: EngineRenderToSinkOptions): Promise<EngineRenderResult>;
	dispose(): Promise<void>;
}

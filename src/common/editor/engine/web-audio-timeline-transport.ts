/* SPDX-License-Identifier: AGPL-3.0-only */

import { clockedPlaybackStartLeadSeconds } from '../recording-start-lead.ts';
import { soundscaperNativeAudioDestination } from '../soundscaper-native-audio-renderer.ts';
import { recordWebCoreStreamPlayback, recordWebCoreStreamUnderrun } from '../web-core-stream-diagnostics.ts';
import { throwIfAborted } from './async-utils.ts';
import { prepareExactAudioWarpPlayback, projectHasAuthoredAudioWarp } from './audio-warp-fallback.ts';
import { clampFrame, DEFAULT_SAMPLE_RATE } from './buffer-math.ts';
import { scheduleProjectClips } from './clip-scheduler.ts';
import type { ClockedPlaybackStartHook } from './clocked-playback-start.ts';
import { disposeGraph } from './dispose-project-graph.ts';
import { ensureProjectWorklets } from './effect-worklets.ts';
import { getParametricEqWasmModule } from './parametric-eq-worklet.ts';
import { isPlaybackLoopEnabled, resetPlaybackFrequencyRange } from './playback-frequency-range.ts';
import { playbackOutputDestination } from './playback-output.ts';
import { assertPlaybackRequestCurrent, playbackRequestIsCurrent, resetPlaybackSession, setPendingPlaybackClocked } from './playback-session.ts';
import { capturePlaybackSourceResolver } from './playback-source-resolver.ts';
import { buildProjectGraph } from './project-graph.ts';
import type { EnginePlayOptions } from './public-api.ts';
import {
	ENGINE_ASSERT_ACTIVE, ENGINE_CANCEL_SCRUB, ENGINE_EMIT_PARAMETRIC_EQ_ERROR, ENGINE_ENSURE_MASTER_LOUDNESS_METER,
	ENGINE_GET_CHUNK_STREAM_CLIENT, ENGINE_HALT_GRAPH, ENGINE_SCHEDULE_PLAYBACK, ENGINE_SCHEDULE_PREPARED_SPEED_PLAYBACK,
} from './runtime-symbols.ts';
import type { EngineRuntimeHost } from './runtime-types.ts';

function isAbortError(error: unknown): boolean {
	return Boolean(error && typeof error === 'object' && 'name' in error && error.name === 'AbortError');
}

export async function playWebAudioTimeline(this: EngineRuntimeHost, { clockedStart = false, onBeforeStart }: EnginePlayOptions = {}): Promise<void> {
	capturePlaybackSourceResolver(this);
	this[ENGINE_CANCEL_SCRUB]();
	const generation = this.scrubGeneration;
	// The request stays marked while this method is suspended. A project
	// reload in that window replaces the generation above and this method
	// returns quietly, so applyProject() reads the mark and reissues the
	// request over the reloaded project: a Play pressed while the editor was
	// still settling its sources used to do nothing at all.
	const request = ++this.playRequestSequence;
	this.pendingPlayRequest = request;
	setPendingPlaybackClocked(this, clockedStart);
	const minimumStartLeadSeconds = clockedStart ? clockedPlaybackStartLeadSeconds(false) : 0;
	try {
		this.playbackRate = 1;
		this.preparedSpeedPlayback = null;
		const context = await this.getAudioContext();
		if (!playbackRequestIsCurrent(this, generation)) return;
		if (this.positionFrame >= this.playbackDurationFrames) this.positionFrame = 0;
		if (isPlaybackLoopEnabled(this) && (this.positionFrame < this.loop.startFrame || this.positionFrame >= this.loop.endFrame)) this.positionFrame = this.loop.startFrame;
		if (projectHasAuthoredAudioWarp(this.project)
			&& this.getAudioWarpRenderStatus().path === 'exact-offline') {
			// A normal exact run ends at authored content; an explicit loop may
			// also include selected silence from the extended editor timeline.
			if (this.positionFrame >= this.durationFrames && !isPlaybackLoopEnabled(this)) this.positionFrame = 0;
			await prepareExactAudioWarpPlayback(this, this.positionFrame);
			if (!playbackRequestIsCurrent(this, generation)) return;
			this.playbackMode = 'audio-warp-exact';
			await this[ENGINE_ENSURE_MASTER_LOUDNESS_METER](context);
			if (!playbackRequestIsCurrent(this, generation)) return;
			await this[ENGINE_SCHEDULE_PREPARED_SPEED_PLAYBACK](this.positionFrame, context.currentTime, minimumStartLeadSeconds, onBeforeStart);
			return;
		}
		this.playbackMode = 'normal';
		await ensureProjectWorklets(context, this.project);
		if (!playbackRequestIsCurrent(this, generation)) return;
		await this[ENGINE_ENSURE_MASTER_LOUDNESS_METER](context);
		if (!playbackRequestIsCurrent(this, generation)) return;
		await this[ENGINE_SCHEDULE_PLAYBACK](this.positionFrame, context.currentTime, minimumStartLeadSeconds, onBeforeStart);
	} catch (error) {
		if (playbackRequestIsCurrent(this, generation)) throw error;
	} finally {
		if (this.pendingPlayRequest === request && this.state !== 'playing') resetPlaybackFrequencyRange(this);
		if (this.pendingPlayRequest === request) { this.pendingPlayRequest = 0; setPendingPlaybackClocked(this, false); }
	}
}

export async function playWebAudioTimelineSpeed(this: EngineRuntimeHost, generation: number, minimumStartLeadSeconds: number,
	signal: AbortSignal | null, onBeforeStart?: ClockedPlaybackStartHook): Promise<void> {
	this.playbackMode = 'naive';
	this.preparedSpeedPlayback = null;
	const context = await this.getAudioContext();
	throwIfAborted(signal);
	assertPlaybackRequestCurrent(this, generation);
	await ensureProjectWorklets(context, this.project);
	throwIfAborted(signal);
	assertPlaybackRequestCurrent(this, generation);
	await this[ENGINE_SCHEDULE_PLAYBACK](this.positionFrame, context.currentTime, minimumStartLeadSeconds, onBeforeStart);
	throwIfAborted(signal);
	assertPlaybackRequestCurrent(this, generation);
}

export async function playWebAudioTimelineAt(this: EngineRuntimeHost, contextTime: number,
	fromFrame = this.positionFrame, onBeforeStart?: ClockedPlaybackStartHook): Promise<number> {
	this[ENGINE_ASSERT_ACTIVE]();
	if (this.ownsTimelineAudio) throw new Error('The product backend owns clocked timeline playback.');
	resetPlaybackFrequencyRange(this);
	if (!this.project) throw new Error('Load an audio editor project before playback.');
	resetPlaybackSession(this);
	capturePlaybackSourceResolver(this);
	// Recording and the other clocked starts run to their own end, never to
	// the end of whatever bounded the last thing that was played.
	this.playRange = null;
	this[ENGINE_CANCEL_SCRUB]();
	const generation = this.scrubGeneration;
	this.playbackRate = 1;
	this.preparedSpeedPlayback = null;
	const context = await this.getAudioContext();
	assertPlaybackRequestCurrent(this, generation);
	if (projectHasAuthoredAudioWarp(this.project)
		&& this.getAudioWarpRenderStatus().path === 'exact-offline') {
		let scheduledFrame = clampFrame(fromFrame, 0, isPlaybackLoopEnabled(this) ? this.playbackDurationFrames : this.durationFrames);
		if (isPlaybackLoopEnabled(this) && (scheduledFrame < this.loop.startFrame || scheduledFrame >= this.loop.endFrame)) {
			scheduledFrame = this.loop.startFrame;
		}
		if (scheduledFrame >= this.durationFrames && !isPlaybackLoopEnabled(this)) {
			return Math.max(context.currentTime, Number(contextTime) || context.currentTime);
		}
		await prepareExactAudioWarpPlayback(this, scheduledFrame);
		assertPlaybackRequestCurrent(this, generation);
		this.playbackMode = 'audio-warp-exact';
		await this[ENGINE_ENSURE_MASTER_LOUDNESS_METER](context);
		assertPlaybackRequestCurrent(this, generation);
		const scheduledTime = Math.max(context.currentTime, Number(contextTime) || context.currentTime);
		this.positionFrame = scheduledFrame;
		const scheduled = await this[ENGINE_SCHEDULE_PREPARED_SPEED_PLAYBACK](this.positionFrame, scheduledTime, clockedPlaybackStartLeadSeconds(Boolean(onBeforeStart)), onBeforeStart);
		assertPlaybackRequestCurrent(this, generation);
		return scheduled;
	}
	this.playbackMode = 'normal';
	await ensureProjectWorklets(context, this.project);
	assertPlaybackRequestCurrent(this, generation);
	await this[ENGINE_ENSURE_MASTER_LOUDNESS_METER](context);
	assertPlaybackRequestCurrent(this, generation);
	const scheduledTime = Math.max(context.currentTime, Number(contextTime) || context.currentTime);
	this.positionFrame = clampFrame(fromFrame, 0, this.playbackDurationFrames);
	const scheduled = await this[ENGINE_SCHEDULE_PLAYBACK](this.positionFrame, scheduledTime, clockedPlaybackStartLeadSeconds(Boolean(onBeforeStart)), onBeforeStart);
	assertPlaybackRequestCurrent(this, generation);
	return scheduled;
}

export async function scrubWebAudioTimeline(this: EngineRuntimeHost,
	range: () => Readonly<{ start: number; end: number }> | null, generation: number): Promise<number> {
	if (this.scrubAuditioner) capturePlaybackSourceResolver(this);
	const context = await this.getAudioContext();
	if (!range() || !this.project) return this.positionFrame;
	if (projectHasAuthoredAudioWarp(this.project)
		&& this.getAudioWarpRenderStatus().path === 'exact-offline') {
		throw new Error('Audio warp scrub preview requires realtime warp acceleration.');
	}
	await ensureProjectWorklets(context, this.project);
	const slice = range();
	if (!slice || !this.project) return this.positionFrame;
	const { start: fromFrame, end: toFrame } = slice;
	const graph = buildProjectGraph(context, playbackOutputDestination(
		this, context, soundscaperNativeAudioDestination(context, context.destination),
	), this.project, {
		metering: false,
		respectMuteSolo: true,
		monitoring: true,
		graph: this.projectGraphSelection ?? undefined,
		parametricEqWasmModule: getParametricEqWasmModule(context),
		onParametricEqError: (error) => this[ENGINE_EMIT_PARAMETRIC_EQ_ERROR](error),
	});
	this.graph = graph;
	try {
		const schedule = await scheduleProjectClips({
			context,
			project: this.project,
			sources: this.sources,
			trackInputs: graph.trackInputs,
			trackGainParams: graph.trackGainParams,
			projectGainParams: graph.projectGainParams,
			parameterRegistry: graph.parameterRegistry,
			fromFrame,
			toFrame,
			contextStartTime: context.currentTime,
			sampleRate: this.sampleRate,
			reversedBuffers: this.reversedBuffers,
			sourceResolver: this.sourceResolver,
			chunkSources: this.chunkSources,
			activeSources: graph.sources,
			allNodes: graph.nodes,
			mode: 'live',
			chunkStreamClient: this[ENGINE_GET_CHUNK_STREAM_CLIENT](),
			chunkAudioNodeFactory: this.chunkAudioNodeFactory,
			signal: graph.abortController.signal,
			onStreamUnderrun: recordWebCoreStreamUnderrun,
			deferStartUntilPrimed: true,
		});
		if (this.graph !== graph || !this.scrubbing || generation !== this.scrubGeneration) return this.positionFrame;
		recordWebCoreStreamPlayback(schedule.streamedClips);
		const latencyMs = (graph.latencyFrames || 0) / (context.sampleRate || DEFAULT_SAMPLE_RATE) * 1000;
		const scheduledDelayMs = Math.max(0, (schedule.contextStartTime - context.currentTime) * 1000);
		this.scrubTimer = globalThis.setTimeout(() => {
			if (this.graph !== graph || generation !== this.scrubGeneration) return;
			disposeGraph(graph, true);
			this.graph = null;
			this.scrubTimer = null;
		}, scheduledDelayMs + latencyMs + (toFrame - fromFrame) / this.sampleRate * 1000);
	} catch (error) {
		if (this.graph === graph) this[ENGINE_HALT_GRAPH]();
		if (!isAbortError(error)) throw error;
	}
	return this.positionFrame;
}

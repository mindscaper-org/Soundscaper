/* SPDX-License-Identifier: AGPL-3.0-only */

import { soundscaperNativeAudioDestination } from '../soundscaper-native-audio-renderer.ts';
import { recordWebCoreStreamPlayback, recordWebCoreStreamUnderrun } from '../web-core-stream-diagnostics.ts';
import { DEFAULT_SAMPLE_RATE, playRangeStopFrame } from './buffer-math.ts';
import { scheduleProjectClips } from './clip-scheduler.ts';
import { buildPlaybackGraph } from './playback-graph.ts';
import { disposeGraph } from './dispose-project-graph.ts';
import { parallelStackSourceStartTime, setParallelStackEndFrame } from './parallel-stack-playback.ts';
import { playbackOutputDestination } from './playback-output.ts';
import { beginPlaybackSchedule } from './playback-session.ts';
import { isPlaybackLoopEnabled } from './playback-frequency-range.ts';
import { observeActiveStreamCompletion, unexpectedActiveStreamAbort } from './playback-stream-failure.ts';
import { roundScheduledParameterContextFrameOffset } from './scheduled-parameter-registry.ts';
import {
	ENGINE_EMIT_POSITION,
	ENGINE_ENSURE_MASTER_LOUDNESS_METER,
	ENGINE_GET_CHUNK_STREAM_CLIENT,
	ENGINE_HANDLE_SCHEDULING_ERROR,
	ENGINE_HALT_GRAPH,
	ENGINE_SCHEDULE_LOOP_AHEAD,
	ENGINE_SCHEDULE_PLAYBACK,
	ENGINE_SET_STATE,
	ENGINE_START_TICKER,
} from './runtime-symbols.ts';
import type { ClockedPlaybackStartHook } from './clocked-playback-start.ts';
import type { EngineRuntimeHost } from './runtime-types.ts';

export async function scheduleWebAudioTimeline(
	this: EngineRuntimeHost,
	fromFrame: number,
	scheduledTime = this.context?.currentTime || 0,
	minimumStartLeadSeconds = 0,
	onBeforeStart?: ClockedPlaybackStartHook,
): Promise<number> {
	const context = this.context;
	const project = this.project;
	if (!context || !project) return scheduledTime;
	const current = beginPlaybackSchedule(this);
	if (this.meterListeners.size && !this.masterLoudnessMeter && !this.masterLoudnessMeterError) {
		await this[ENGINE_ENSURE_MASTER_LOUDNESS_METER](context);
	}
	if (!current()) return scheduledTime;
	this[ENGINE_HALT_GRAPH]();
	const playbackDestination = playbackOutputDestination(
		this, context, soundscaperNativeAudioDestination(context, context.destination),
	);
	const meteringAtBuild = this.meterListeners.size > 0;
	const prepared = buildPlaybackGraph(this, this.masterLoudnessMeter?.node || playbackDestination, fromFrame);
	const preparedGraph = prepared instanceof Promise ? await prepared : prepared;
	if (!current()) {
		if (preparedGraph) disposeGraph(preparedGraph, true);
		return scheduledTime;
	}
	// A worker may fault after preparation resolves but before this suspended
	// scheduler resumes. Its failure callback has already retired that graph.
	if (!preparedGraph) return scheduledTime;
	if (preparedGraph.abortController.signal.aborted) {
		const reason: unknown = preparedGraph.abortController.signal.reason;
		if (reason instanceof Error && reason.name !== 'AbortError') throw reason;
		return scheduledTime;
	}
	this.graph = preparedGraph;
	if (meteringAtBuild !== (this.meterListeners.size > 0)) {
		this[ENGINE_HALT_GRAPH]();
		return this[ENGINE_SCHEDULE_PLAYBACK](fromFrame, context.currentTime, minimumStartLeadSeconds, onBeforeStart);
	}
	if (isPlaybackLoopEnabled(this) && this.loop.endFrame > this.loop.startFrame
		&& (fromFrame < this.loop.startFrame || fromFrame >= this.loop.endFrame)) fromFrame = this.loop.startFrame;
	const stopFrame = isPlaybackLoopEnabled(this)
		? this.loop.endFrame
		: playRangeStopFrame(this.playRange, fromFrame, this.playbackDurationFrames);
	this.playEndFrame = Math.max(fromFrame, stopFrame);
	this.playbackStartFrame = fromFrame;
	this.positionFrame = fromFrame;
	scheduledTime = parallelStackSourceStartTime(preparedGraph, scheduledTime);
	this.playbackStartTime = scheduledTime + (this.graph.latencyFrames || 0) / (context.sampleRate || DEFAULT_SAMPLE_RATE);
	const graph = this.graph;
	const loopAtSchedule = this.loop;
	const rangeAtSchedule = this.playRange;
	const meteringAtSchedule = this.meterListeners.size > 0;
	let schedule;
	try {
		schedule = await scheduleProjectClips({
			context,
			project,
			sources: this.sources,
			trackInputs: this.graph.trackInputs,
			trackGainParams: this.graph.trackGainParams,
			projectGainParams: this.graph.projectGainParams,
			parameterRegistry: this.graph.parameterRegistry,
			fromFrame,
			toFrame: this.playEndFrame,
			contextStartTime: scheduledTime,
			sampleRate: this.sampleRate,
			transportRate: this.playbackRate,
			reversedBuffers: this.reversedBuffers,
			sourceResolver: this.sourceResolver,
			chunkSources: this.chunkSources,
			activeSources: this.graph.sources,
			allNodes: this.graph.nodes,
			mode: 'live',
			chunkStreamClient: this[ENGINE_GET_CHUNK_STREAM_CLIENT](),
			chunkAudioNodeFactory: this.chunkAudioNodeFactory,
			signal: graph.abortController.signal,
			onStreamUnderrun: recordWebCoreStreamUnderrun,
			deferStartUntilPrimed: true,
			allowUnstartedStartRebase: true,
			minimumStartLeadSeconds,
			onBeforeStart,
		});
	} catch (error) {
		if (this.graph === graph) this[ENGINE_HALT_GRAPH]();
		throw error;
	}
	if (this.graph !== graph) return schedule.contextStartTime;
	if (this.loop !== loopAtSchedule || this.playRange !== rangeAtSchedule
		|| meteringAtSchedule !== (this.meterListeners.size > 0)) {
		this[ENGINE_HALT_GRAPH]();
		return this[ENGINE_SCHEDULE_PLAYBACK](fromFrame, context.currentTime, minimumStartLeadSeconds, onBeforeStart);
	}
	observeActiveStreamCompletion(this, graph, schedule.waitForStreamedClips);
	recordWebCoreStreamPlayback(schedule.streamedClips);
	scheduledTime = schedule.contextStartTime;
	this.playbackStartTime = scheduledTime + (this.graph.latencyFrames || 0) / (context.sampleRate || DEFAULT_SAMPLE_RATE);
	if (!isPlaybackLoopEnabled(this)) setParallelStackEndFrame(graph, () => Math.round(scheduledTime * context.sampleRate)
		+ roundScheduledParameterContextFrameOffset(this.playEndFrame, fromFrame, this.sampleRate, context.sampleRate, this.playbackRate, graph.latencyFrames));
	if (isPlaybackLoopEnabled(this) && this.loop.endFrame > this.loop.startFrame) {
		this.loopScheduleTime = scheduledTime + (this.loop.endFrame - fromFrame) / (this.sampleRate * this.playbackRate);
		this[ENGINE_SCHEDULE_LOOP_AHEAD]();
	}
	this[ENGINE_SET_STATE]('playing');
	this.masterLoudnessMeter?.setRunning(!this.loudnessMeasurementManuallyPaused);
	this[ENGINE_START_TICKER]();
	this[ENGINE_EMIT_POSITION]();
	return scheduledTime;
}

export function scheduleWebAudioTimelineLoop(engine: EngineRuntimeHost): void {
	const { context, project, graph } = engine;
	if (!context || !project || !graph) return;
	const durationSeconds = (engine.loop.endFrame - engine.loop.startFrame) / (engine.sampleRate * engine.playbackRate);
	if (!(durationSeconds > 0)) return;
	const horizon = context.currentTime + Math.max(0.25, engine.meterInterval / 1000 * 4);
	// Web Audio starts a past-dated source immediately from its offset, so an
	// iteration whose start time has already passed would play stacked over the
	// live one. Skip whole iterations forward, which keeps the loop grid aligned
	// with the position readout.
	if (engine.loopScheduleTime < context.currentTime) {
		const missed = Math.ceil((context.currentTime - engine.loopScheduleTime) / durationSeconds);
		engine.loopScheduleTime += missed * durationSeconds;
	}
	let scheduledIterations = 0;
	while (engine.loopScheduleTime < horizon && scheduledIterations < 1_024) {
		void scheduleProjectClips({
			context,
			project,
			sources: engine.sources,
			trackInputs: graph.trackInputs,
			trackGainParams: graph.trackGainParams,
			projectGainParams: graph.projectGainParams,
			parameterRegistry: graph.parameterRegistry,
			fromFrame: engine.loop.startFrame,
			toFrame: engine.loop.endFrame,
			contextStartTime: engine.loopScheduleTime,
			sampleRate: engine.sampleRate,
			transportRate: engine.playbackRate,
			reversedBuffers: engine.reversedBuffers,
			sourceResolver: engine.sourceResolver,
			chunkSources: engine.chunkSources,
			activeSources: graph.sources,
			allNodes: graph.nodes,
			mode: 'live',
			chunkStreamClient: engine[ENGINE_GET_CHUNK_STREAM_CLIENT](),
			chunkAudioNodeFactory: engine.chunkAudioNodeFactory,
			signal: graph.abortController.signal,
			onStreamUnderrun: recordWebCoreStreamUnderrun,
		}).then((schedule) => {
			if (engine.graph !== graph || graph.abortController.signal.aborted) return;
			observeActiveStreamCompletion(engine, graph, schedule.waitForStreamedClips);
			recordWebCoreStreamPlayback(schedule.streamedClips);
		}).catch((error) => {
			if (engine.graph === graph && !graph.abortController.signal.aborted) engine[ENGINE_HANDLE_SCHEDULING_ERROR](unexpectedActiveStreamAbort(error));
		});
		engine.loopScheduleTime += durationSeconds;
		scheduledIterations += 1;
	}
}

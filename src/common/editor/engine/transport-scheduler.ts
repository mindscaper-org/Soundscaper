/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	createEbuR128MeterNode,
} from '../ebu-r128-node.js';
import { resolveAdmEbuChannelWeights } from '../loudness-channel-layout.ts';
import { configureMasterLoudnessMeterChannelCount } from '../surround-monitoring.ts';
import { soundscaperNativeAudioDestination } from '../soundscaper-native-audio-renderer.ts';
import { schedulePreparedSpeedPlayback, scheduleSilentPreparedLoopAhead } from './prepared-speed-playback-scheduler.ts';
import { disposeGraph } from './dispose-project-graph.ts';
import { cancelParallelStackPreparation } from './parallel-stack-playback.ts';
export { disposeGraph } from './dispose-project-graph.ts';
import { playbackOutputDestination } from './playback-output.ts';
import { beginPlaybackSchedule, setPendingPlaybackClocked } from './playback-session.ts';
import { isPlaybackLoopEnabled } from './playback-frequency-range.ts';
import { suspendParallelProductionMeterSessionV21 } from './production-meter-runtime-session-v21.ts';
import { samplePlaybackMeters } from './playback-meter-sampling.ts';
import { cancelCutPreviewRender, isCutPreviewActive, releaseCutPreview } from './cut-preview.ts';
import { cancelProjectRefresh } from './project-refresh-state.ts';
import { scheduleWebAudioTimeline, scheduleWebAudioTimelineLoop } from './web-audio-timeline-scheduler.ts';
import {
	ENGINE_CANCEL_SCRUB,
	ENGINE_EMIT_METERS,
	ENGINE_EMIT_PARAMETRIC_EQ_ERROR,
	ENGINE_EMIT_POSITION,
	ENGINE_ENSURE_MASTER_LOUDNESS_METER,
	ENGINE_GET_CHUNK_STREAM_CLIENT,
	ENGINE_HALT_GRAPH,
	ENGINE_SCHEDULE_CURRENT_PLAYBACK,
	ENGINE_SCHEDULE_LOOP_AHEAD,
	ENGINE_SCHEDULE_PLAYBACK,
	ENGINE_SCHEDULE_PREPARED_SPEED_PLAYBACK,
	ENGINE_SET_STATE,
	ENGINE_START_TICKER,
	ENGINE_STOP_TICKER,
} from './runtime-symbols.ts';
import type {
	EngineRuntimeMethodMap,
	EngineRuntimeHost,
} from './runtime-types.ts';

export const engineTransportSchedulerMethods = {
async [ENGINE_SCHEDULE_CURRENT_PLAYBACK](this: EngineRuntimeHost, fromFrame, scheduledTime = this.context?.currentTime || 0) {
		if ((this.playbackMode === 'staffpad' && this.preparedSpeedPlayback)
			|| (this.playbackMode === 'audio-warp-exact' && this.preparedAudioWarpPlayback)) {
			return this[ENGINE_SCHEDULE_PREPARED_SPEED_PLAYBACK](fromFrame, scheduledTime);
		}
		return this[ENGINE_SCHEDULE_PLAYBACK](fromFrame, scheduledTime);
	},

async [ENGINE_SCHEDULE_PREPARED_SPEED_PLAYBACK](this: EngineRuntimeHost, fromFrame, scheduledTime = this.context?.currentTime || 0, minimumStartLeadSeconds = 0, onBeforeStart) {
		const current = beginPlaybackSchedule(this);
		return schedulePreparedSpeedPlayback(this, fromFrame, scheduledTime, current, minimumStartLeadSeconds, onBeforeStart);
	},

[ENGINE_SCHEDULE_PLAYBACK]: scheduleWebAudioTimeline,

[ENGINE_GET_CHUNK_STREAM_CLIENT]() {
		if (!this.chunkSources.size) return null;
		if (!this.chunkStreamClient) this.chunkStreamClient = this.chunkStreamClientFactory();
		return this.chunkStreamClient;
	},

async [ENGINE_ENSURE_MASTER_LOUDNESS_METER](context) {
		if (!this.meterListeners.size) return this.masterLoudnessMeter;
		const meterChannelCount = configureMasterLoudnessMeterChannelCount(
			context.destination,
			this.project?.masterChannels,
		);
		const meterChannelWeights = meterChannelCount === null ? null : resolveAdmEbuChannelWeights(
			this.project?.metadata?.adm,
			meterChannelCount,
		);
		if ((this.masterLoudnessMeterChannelCount !== null
			&& this.masterLoudnessMeterChannelCount !== meterChannelCount)
			|| this.masterLoudnessMeterChannelWeights !== meterChannelWeights) {
			this.masterLoudnessMeter?.dispose();
			this.masterLoudnessMeter = null;
			this.masterLoudnessMeterChannelCount = null;
			this.masterLoudnessMeterChannelWeights = null;
			this.masterLoudnessMeterPromise = null;
			this.masterLoudnessMeterError = null;
		}
		if (meterChannelCount === null) {
			if (!this.masterLoudnessMeterError) {
				this.masterLoudnessMeterError = new RangeError(
					'Master loudness metering supports up to 8 channels; immersive playback continues without loudness metering.',
				);
			}
			return null;
		}
		if (this.masterLoudnessMeter || this.masterLoudnessMeterError) {
			return this.masterLoudnessMeter;
		}
		if (this.masterLoudnessMeterPromise) return this.masterLoudnessMeterPromise;
		this.masterLoudnessMeterChannelCount = meterChannelCount;
		this.masterLoudnessMeterChannelWeights = meterChannelWeights;
		const lifecycleGeneration = this.lifecycleGeneration;
		const requestIsCurrent = (): boolean => !this.disposed
			&& this.lifecycleGeneration === lifecycleGeneration
			&& this.context === context
			&& this.masterLoudnessMeterChannelCount === meterChannelCount
			&& this.masterLoudnessMeterChannelWeights === meterChannelWeights;
		const pending = (async () => {
			try {
				const meter = await createEbuR128MeterNode(context, {
					channelCount: meterChannelCount,
					...(meterChannelWeights ? { channelWeights: meterChannelWeights } : {}),
					passthrough: true,
					running: this.state === 'playing' && !this.loudnessMeasurementManuallyPaused,
					onMeter: (reading: unknown) => {
						if (!requestIsCurrent()) return;
						this.latestMasterLoudnessMeter = reading && typeof reading === 'object'
							? reading as Readonly<{ loudness?: unknown }>
							: null;
					},
				});
				if (!requestIsCurrent()) {
					meter.dispose();
					return null;
				}
				if (this.masterLoudnessMeter) {
					meter.dispose();
					return this.masterLoudnessMeter;
				}
				meter.node.connect(playbackOutputDestination(
					this, context, soundscaperNativeAudioDestination(context, context.destination),
				));
				this.masterLoudnessMeterError = null;
				this.masterLoudnessMeter = meter;
				return meter;
			} catch (error) {
				if (requestIsCurrent() && !this.masterLoudnessMeter) this.masterLoudnessMeterError = error;
				return null;
			}
		})();
		this.masterLoudnessMeterPromise = pending;
		try {
			return await pending;
		} finally {
			if (this.masterLoudnessMeterPromise === pending) this.masterLoudnessMeterPromise = null;
		}
	},

[ENGINE_START_TICKER]() {
		this[ENGINE_STOP_TICKER]();
		this.ticker = globalThis.setInterval(() => {
			if (this.state !== 'playing') return;
			const frame = this.getPositionFrames();
			this[ENGINE_EMIT_POSITION](frame);
			this[ENGINE_EMIT_METERS]();
			if (!isCutPreviewActive(this) && isPlaybackLoopEnabled(this) && this.loop.endFrame > this.loop.startFrame) {
				this[ENGINE_SCHEDULE_LOOP_AHEAD]();
				return;
			}
			if (frame < this.playEndFrame) return;
			// A bounded run leaves the playhead on the boundary it stopped at, so
			// pressing play again replays the selection instead of the silence
			// between it and the end of the timeline. The range belonged to this
			// run and retires with it.
			this.positionFrame = Math.min(this.playbackDurationFrames, this.playEndFrame);
			this.playRange = null;
			this[ENGINE_HALT_GRAPH]();
			this.masterLoudnessMeter?.setRunning(false);
			this[ENGINE_SET_STATE]('stopped');
			this[ENGINE_EMIT_POSITION]();
		}, this.meterInterval);
		(this.ticker as unknown as { unref?(): void })?.unref?.();
	},

[ENGINE_SCHEDULE_LOOP_AHEAD]() {
		if (!this.graph || !this.context || !this.project || !isPlaybackLoopEnabled(this)) return;
		if (this.playbackMode === 'staffpad') return scheduleSilentPreparedLoopAhead(this);
		if (this.playbackMode === 'audio-warp-exact') return;
		scheduleWebAudioTimelineLoop(this);
	},

[ENGINE_STOP_TICKER]() {
		if (this.ticker !== null) {
			globalThis.clearInterval(this.ticker);
			this.ticker = null;
		}
	},

[ENGINE_CANCEL_SCRUB]() {
		cancelProjectRefresh(this);
	cancelCutPreviewRender(this);
		this.pendingPlayRequest = 0;
		setPendingPlaybackClocked(this, false);
		this.scrubbing = false;
		this.scrubNextAt = 0;
		this.scrubGeneration += 1;
	},

[ENGINE_HALT_GRAPH]() {
		cancelParallelStackPreparation(this);
		releaseCutPreview(this);
		this.masterLoudnessMeter?.setRunning(false);
		this[ENGINE_STOP_TICKER]();
		suspendParallelProductionMeterSessionV21(this);
		if (this.scrubTimer !== null) {
			globalThis.clearTimeout(this.scrubTimer);
			this.scrubTimer = null;
		}
		if (this.graph) {
			disposeGraph(this.graph, true);
			this.graph = null;
		}
	},

[ENGINE_EMIT_POSITION](this: EngineRuntimeHost, frame = this.getPositionFrames()) {
		for (const listener of this.positionListeners) listener(frame, this.playbackDurationFrames);
	},

[ENGINE_EMIT_METERS]() {
		if (!this.graph || !this.meterListeners.size) return;
		const meter = samplePlaybackMeters(this);
		if (!meter) return;
		for (const listener of this.meterListeners) listener(meter);
	},

[ENGINE_EMIT_PARAMETRIC_EQ_ERROR](error) {
		for (const listener of this.parametricEqErrorListeners) listener(error);
	},

} satisfies EngineRuntimeMethodMap<
	| typeof ENGINE_SCHEDULE_CURRENT_PLAYBACK
	| typeof ENGINE_SCHEDULE_PREPARED_SPEED_PLAYBACK
	| typeof ENGINE_SCHEDULE_PLAYBACK
	| typeof ENGINE_GET_CHUNK_STREAM_CLIENT
	| typeof ENGINE_ENSURE_MASTER_LOUDNESS_METER
	| typeof ENGINE_START_TICKER
	| typeof ENGINE_SCHEDULE_LOOP_AHEAD
	| typeof ENGINE_STOP_TICKER
	| typeof ENGINE_CANCEL_SCRUB
	| typeof ENGINE_HALT_GRAPH
	| typeof ENGINE_EMIT_POSITION
	| typeof ENGINE_EMIT_METERS
	| typeof ENGINE_EMIT_PARAMETRIC_EQ_ERROR
>;

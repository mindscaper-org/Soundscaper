/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	throwIfAborted,
} from './async-utils.ts';
import {
	projectHasAuthoredAudioWarp,
} from './audio-warp-fallback.ts';
import {
	clamp,
	clampFrame,
	DEFAULT_SAMPLE_RATE,
	normalizeLoop,
	normalizePlayAtSpeedRate,
	normalizePlayRange,
	positiveInteger,
} from './buffer-math.ts';
import { assertPreparedSpeedMemorySafe, prepareSpeedRender } from './prepared-speed-render.ts';
import { rememberPlaybackPitchPreserver } from './project-refresh-speed.ts';
import { capturePlaybackSourceResolver } from './playback-source-resolver.ts';
import { assertPlaybackRequestCurrent, playbackRequestIsCurrent, resetPlaybackSession } from './playback-session.ts';
import { isPlaybackLoopEnabled, resetPlaybackFrequencyRange } from './playback-frequency-range.ts';
import { isCutPreviewActive, isCutPreviewPaused, pauseCutPreview, readCutPreviewPosition, resumeCutPreview } from './cut-preview.ts';
import { resetProductionMeterSessionV21 } from './production-meter-runtime-session-v21.ts';
import { clockedPlaybackStartLeadSeconds } from '../recording-start-lead.ts';
import { playWebAudioTimeline, playWebAudioTimelineAt, playWebAudioTimelineSpeed, scrubWebAudioTimeline } from './web-audio-timeline-transport.ts';
import {
	ENGINE_ASSERT_ACTIVE,
	ENGINE_CANCEL_SCRUB,
	ENGINE_EMIT_POSITION,
	ENGINE_HANDLE_SCHEDULING_ERROR,
	ENGINE_HALT_GRAPH,
	ENGINE_SCHEDULE_CURRENT_PLAYBACK,
	ENGINE_SCHEDULE_PREPARED_SPEED_PLAYBACK,
	ENGINE_SET_STATE,
} from './runtime-symbols.ts';
import type {
	EngineRuntimeMethodMap,
} from './runtime-types.ts';
const DEFAULT_SCRUB_FRAME_MS = 50;
function monotonicMilliseconds(): number {
	return globalThis.performance?.now?.() ?? Date.now();
}
export const engineTransportControlMethods = {
async play({ clockedStart = false, onBeforeStart } = {}) {
		this[ENGINE_ASSERT_ACTIVE]();
		if (!this.project) throw new Error('Load an audio editor project before playback.');
		const previewResume = this.state === 'paused' ? resumeCutPreview(this) : null;
		if (this.state === 'playing' || previewResume) return previewResume ?? undefined;
		if (this.ownsTimelineAudio) throw new Error('The product backend owns timeline playback.');
		await playWebAudioTimeline.call(this, { clockedStart, onBeforeStart });
	},

async playAtSpeed(rate, {
		clockedStart = false,
		onBeforeStart,
		preservePitch = false,
		pitchPreserver = null,
		signal = null,
		onProgress = null,
	} = {}) {
		this[ENGINE_ASSERT_ACTIVE]();
		resetPlaybackFrequencyRange(this);
		if (!this.project) throw new Error('Load an audio editor project before playback.');
		if (this.state === 'playing') return;
		if (this.ownsTimelineAudio && !preservePitch) throw new Error('The product backend owns timeline playback.');
		if (!this.ownsTimelineAudio) capturePlaybackSourceResolver(this);
		this[ENGINE_CANCEL_SCRUB]();
		const generation = this.scrubGeneration;
		const normalizedRate = normalizePlayAtSpeedRate(rate);
		const minimumStartLeadSeconds = clockedStart ? clockedPlaybackStartLeadSeconds(false) : 0;
		if (projectHasAuthoredAudioWarp(this.project)
			&& this.getAudioWarpRenderStatus().path === 'exact-offline') {
			throw new Error('Variable-speed audio warp playback requires realtime warp acceleration.');
		}
		const cancelPendingPlayback = () => {
			if (!playbackRequestIsCurrent(this, generation)) return;
			const position = this.getPositionFrames();
			const wasPlaying = this.state === 'playing';
			this[ENGINE_CANCEL_SCRUB]();
			this[ENGINE_HALT_GRAPH]();
			this.positionFrame = position;
			if (wasPlaying) this[ENGINE_SET_STATE](this.project ? 'paused' : 'empty');
			this[ENGINE_EMIT_POSITION]();
		};
		signal?.addEventListener('abort', cancelPendingPlayback, { once: true });
		try {
			throwIfAborted(signal);
			if (this.positionFrame >= this.playbackDurationFrames) this.positionFrame = 0;
			if (isPlaybackLoopEnabled(this) && (this.positionFrame < this.loop.startFrame || this.positionFrame >= this.loop.endFrame)) {
				this.positionFrame = this.loop.startFrame;
			}
			if (preservePitch) assertPreparedSpeedMemorySafe(this, normalizedRate);
			this.playbackRate = normalizedRate;
			if (!preservePitch) {
				await playWebAudioTimelineSpeed.call(this, generation, minimumStartLeadSeconds, signal, onBeforeStart);
				return;
			}
			if (typeof pitchPreserver !== 'function') {
				throw new TypeError('Pitch-preserving playback requires a StaffPad renderer.');
			}
			rememberPlaybackPitchPreserver(this, pitchPreserver);
			await prepareSpeedRender(this, normalizedRate, pitchPreserver, signal, onProgress,
				() => assertPlaybackRequestCurrent(this, generation));
			this.playbackMode = 'staffpad';
			const context = await this.getAudioContext();
			throwIfAborted(signal);
			assertPlaybackRequestCurrent(this, generation);
			await this[ENGINE_SCHEDULE_PREPARED_SPEED_PLAYBACK](this.positionFrame, context.currentTime, minimumStartLeadSeconds, onBeforeStart);
			throwIfAborted(signal);
			assertPlaybackRequestCurrent(this, generation);
		} finally {
			signal?.removeEventListener('abort', cancelPendingPlayback);
		}
	},

	playAt: playWebAudioTimelineAt,

pause() {
		this[ENGINE_ASSERT_ACTIVE]();
		this[ENGINE_CANCEL_SCRUB]();
		if (this.state !== 'playing') return resetPlaybackFrequencyRange(this);
		// A selection-only range retires on pause. A cut preview keeps its joined
		// buffer so resuming can finish the same audition.
		this.playRange = null;
		this.positionFrame = pauseCutPreview(this) ?? this.getPositionFrames();
		this[ENGINE_HALT_GRAPH]();
		this.masterLoudnessMeter?.setRunning(false);
		this[ENGINE_SET_STATE]('paused');
		this[ENGINE_EMIT_POSITION]();
	},

seek(frame) {
		this[ENGINE_ASSERT_ACTIVE]();
		let nextFrame = clampFrame(frame, 0, this.playbackDurationFrames);
		const wasPlaying = this.state === 'playing';
		if (!wasPlaying) resetPlaybackSession(this);
		// Rescheduling playback from outside an enabled loop would date the next
		// loop iteration before the context clock, so land on the loop start the
		// way play() and setLoop() already do.
		if (wasPlaying && isPlaybackLoopEnabled(this) && this.loop.endFrame > this.loop.startFrame
			&& (nextFrame < this.loop.startFrame || nextFrame >= this.loop.endFrame)) {
			nextFrame = this.loop.startFrame;
		}
		this[ENGINE_CANCEL_SCRUB]();
		this[ENGINE_HALT_GRAPH]();
		this.positionFrame = nextFrame;
		if (wasPlaying && nextFrame < this.playbackDurationFrames) void this[ENGINE_SCHEDULE_CURRENT_PLAYBACK](nextFrame).catch((error) => this[ENGINE_HANDLE_SCHEDULING_ERROR](error));
		else {
			this[ENGINE_SET_STATE](this.project ? (wasPlaying || this.state === 'paused' ? 'paused' : 'stopped') : 'empty');
			this[ENGINE_EMIT_POSITION]();
		}
		return this.positionFrame;
	},

pauseLoudnessMeasurement() {
		this.loudnessMeasurementManuallyPaused = true;
		this.masterLoudnessMeter?.setRunning(false);
		return this.getLoudnessMeasurementState();
	},

continueLoudnessMeasurement() {
		this.loudnessMeasurementManuallyPaused = false;
		this.masterLoudnessMeter?.setRunning(this.state === 'playing');
		return this.getLoudnessMeasurementState();
	},

resetLoudnessMeasurement() {
		this.masterLoudnessMeter?.reset();
		this.masterLoudnessMeter?.requestSnapshot();
		resetProductionMeterSessionV21(this);
		return this.getLoudnessMeasurementState();
	},

getLoudnessMeasurementState() {
		return Object.freeze({
			manuallyPaused: this.loudnessMeasurementManuallyPaused,
			running: this.state === 'playing' && !this.loudnessMeasurementManuallyPaused,
			error: this.masterLoudnessMeterError,
		});
	},

async scrub(frame, { durationMs = DEFAULT_SCRUB_FRAME_MS } = {}) {
		this[ENGINE_ASSERT_ACTIVE]();
		resetPlaybackFrequencyRange(this);
		if (!this.project) throw new Error('Load an audio editor project before scrubbing.');
		const nextFrame = clampFrame(frame, 0, this.playbackDurationFrames);
		const frameMs = clamp(Number(durationMs) || DEFAULT_SCRUB_FRAME_MS, 16, 250);
		if (!this.scrubbing) {
			if (!this.ownsTimelineAudio) capturePlaybackSourceResolver(this);
			this[ENGINE_CANCEL_SCRUB]();
			this[ENGINE_HALT_GRAPH]();
			this.scrubbing = true;
		}
		this.positionFrame = nextFrame;
		this[ENGINE_SET_STATE]('paused');
		this[ENGINE_EMIT_POSITION]();

		const now = this.monotonicNow ? this.monotonicNow() : monotonicMilliseconds();
		if (now < this.scrubNextAt || nextFrame >= this.playbackDurationFrames) return this.positionFrame;
		this.scrubNextAt = now + frameMs;
		const generation = ++this.scrubGeneration;
		this[ENGINE_HALT_GRAPH]();
		const range = () => {
			const start = this.positionFrame;
			const frameCount = Math.max(1, Math.round(frameMs / 1000 * this.sampleRate));
			const end = Math.min(this.playbackDurationFrames, start + frameCount);
			return this.scrubbing && generation === this.scrubGeneration && this.project && end > start ? { start, end } : null;
		};
		if (this.scrubAuditioner) {
			if (await this.scrubAuditioner(range) || !range()) return this.positionFrame;
		}
		if (this.ownsTimelineAudio) throw new Error('The product backend owns timeline scrub audio.');
		return await scrubWebAudioTimeline.call(this, range, generation);
	},

endScrub() {
		this[ENGINE_ASSERT_ACTIVE]();
		if (!this.scrubbing) return this.positionFrame;
		this[ENGINE_CANCEL_SCRUB]();
		this[ENGINE_HALT_GRAPH]();
		this[ENGINE_SET_STATE](this.project ? 'paused' : 'empty');
		this[ENGINE_EMIT_POSITION]();
		return this.positionFrame;
	},

setLoop(loopOrEnabled, startFrame, endFrame) {
		this[ENGINE_ASSERT_ACTIVE]();
		const value = typeof loopOrEnabled === 'object'
			? loopOrEnabled
			: { enabled: loopOrEnabled, startFrame, endFrame };
		const position = this.state === 'playing' ? this.getPositionFrames() : null;
		this.loop = normalizeLoop(value, this.playbackDurationFrames, this.durationFrames);
		if (position !== null) {
			if (isPlaybackLoopEnabled(this) && (position < this.loop.startFrame || position >= this.loop.endFrame)) {
				this.seek(this.loop.startFrame);
			} else {
				this[ENGINE_HALT_GRAPH]();
				this.positionFrame = position;
				void this[ENGINE_SCHEDULE_CURRENT_PLAYBACK](position).catch((error) => this[ENGINE_HANDLE_SCHEDULING_ERROR](error));
			}
		}
		return { ...this.loop };
	},

/**
 * Bound the next run of playback to a range, or clear the bound with null.
 *
 * The range binds when playback is scheduled, so it is set on a transport that
 * is about to start rather than on one already running. Leaving playback
 * retires it, which is what keeps a recording or a preview from inheriting the
 * selection that bounded the last run.
 */
setPlayRange(range) {
		this[ENGINE_ASSERT_ACTIVE]();
		this.playRange = normalizePlayRange(range, this.playbackDurationFrames);
		return this.playRange ? { ...this.playRange } : null;
	},

getPositionFrames() {
		if (this.state !== 'playing' || !this.context) return this.positionFrame;
		const previewPosition = readCutPreviewPosition(this);
		if (previewPosition !== null) return previewPosition;
		if (this.context.currentTime <= this.playbackStartTime) return this.playbackStartFrame;
		const elapsedFrames = Math.floor((this.context.currentTime - this.playbackStartTime) * this.sampleRate * this.playbackRate);
		if (isPlaybackLoopEnabled(this) && this.loop.endFrame > this.loop.startFrame) {
			const initialFrames = Math.max(0, this.loop.endFrame - this.playbackStartFrame);
			if (elapsedFrames < initialFrames) return this.playbackStartFrame + elapsedFrames;
			const loopFrames = this.loop.endFrame - this.loop.startFrame;
			return this.loop.startFrame + ((elapsedFrames - initialFrames) % loopFrames);
		}
		return clampFrame(this.playbackStartFrame + elapsedFrames, 0, this.playEndFrame);
	},
getState() {
		const cutPreview = isCutPreviewActive(this) || isCutPreviewPaused(this);
		return {
			state: this.state,
			cutPreview,
			positionFrame: this.getPositionFrames(),
			durationFrames: this.durationFrames,
			playbackStartFrame: this.playbackStartFrame,
			playbackEndFrame: this.playEndFrame,
			loop: { ...this.loop, enabled: isPlaybackLoopEnabled(this) && !cutPreview },
			playbackRate: this.playbackRate,
			playbackMode: this.playbackMode,
		};
	},

subscribePosition(listener) {
		if (typeof listener !== 'function') return () => {};
		this.positionListeners.add(listener);
		return () => this.positionListeners.delete(listener);
	},

subscribeMeters(listener) {
		if (typeof listener !== 'function') return () => {};
		const needsMeterGraph = this.meterListeners.size === 0 && this.state === 'playing' && !this.graph?.masterAnalyser;
		this.meterListeners.add(listener);
		if (needsMeterGraph) {
			const position = this.getPositionFrames();
			this.positionFrame = position;
			void this[ENGINE_SCHEDULE_CURRENT_PLAYBACK](position).catch((error) => this[ENGINE_HANDLE_SCHEDULING_ERROR](error));
		}
		return () => this.meterListeners.delete(listener);
	},

subscribeState(listener) {
		if (typeof listener !== 'function') return () => {};
		this.stateListeners.add(listener);
		return () => this.stateListeners.delete(listener);
	},

subscribeParametricEqErrors(listener) {
		if (typeof listener !== 'function') return () => {};
		this.parametricEqErrorListeners.add(listener);
		return () => this.parametricEqErrorListeners.delete(listener);
	}
} satisfies EngineRuntimeMethodMap<
	| 'play'
	| 'playAtSpeed'
	| 'playAt'
	| 'pause'
	| 'seek'
	| 'pauseLoudnessMeasurement'
	| 'continueLoudnessMeasurement'
	| 'resetLoudnessMeasurement'
	| 'getLoudnessMeasurementState'
	| 'scrub'
	| 'endScrub'
	| 'setLoop'
	| 'setPlayRange'
	| 'getPositionFrames'
	| 'getState'
	| 'subscribePosition'
	| 'subscribeMeters'
	| 'subscribeState'
	| 'subscribeParametricEqErrors'
>;

export const engineTransportAccessors = {
get sampleRate() {
		return positiveInteger(this.project?.sampleRate, DEFAULT_SAMPLE_RATE);
	}
} satisfies EngineRuntimeMethodMap<'sampleRate'>;

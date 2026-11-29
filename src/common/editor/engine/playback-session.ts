/* SPDX-License-Identifier: AGPL-3.0-only */

import { createAbortError } from './async-utils.ts';
import { clampFrame } from './buffer-math.ts';
import { resetPlaybackFrequencyRange } from './playback-frequency-range.ts';
import { ENGINE_ASSERT_ACTIVE, ENGINE_CANCEL_SCRUB, ENGINE_EMIT_POSITION, ENGINE_HALT_GRAPH, ENGINE_SET_STATE } from './runtime-symbols.ts';
import type { EngineRuntimeHost, EngineRuntimeMethodMap } from './runtime-types.ts';

// The scheduler's playbackStartFrame changes on seeks and graph rebuilds.
// The session origin remains the place the user started playback.
const sessionStarts = new WeakMap<EngineRuntimeHost, number>();
const clockedPendingStarts = new WeakSet<EngineRuntimeHost>();
const activePlaybackSchedules = new WeakMap<EngineRuntimeHost, object>();

export function beginPlaybackSchedule(engine: EngineRuntimeHost): () => boolean {
	const { context, project, scrubGeneration } = engine;
	const owner = {};
	activePlaybackSchedules.set(engine, owner);
	return () => !engine.disposed && engine.context === context && engine.project === project
		&& engine.scrubGeneration === scrubGeneration && activePlaybackSchedules.get(engine) === owner;
}

export function pendingPlaybackIsClocked(engine: EngineRuntimeHost): boolean {
	return clockedPendingStarts.has(engine);
}

export function setPendingPlaybackClocked(engine: EngineRuntimeHost, clocked: boolean): void {
	if (clocked) clockedPendingStarts.add(engine);
	else clockedPendingStarts.delete(engine);
}

export function playbackSessionStart(engine: EngineRuntimeHost): number | undefined {
	return sessionStarts.get(engine);
}

export function restorePlaybackSessionStart(engine: EngineRuntimeHost, frame: number | undefined): void {
	if (frame !== undefined) sessionStarts.set(engine, frame);
}

export function resetPlaybackSession(engine: EngineRuntimeHost): void {
	sessionStarts.delete(engine);
}

type ActivePlaybackHost = EngineRuntimeHost & { project: NonNullable<EngineRuntimeHost['project']> };

export function playbackRequestIsCurrent(engine: EngineRuntimeHost, generation: number): engine is ActivePlaybackHost {
	return !engine.disposed && engine.project !== null && engine.scrubGeneration === generation;
}

export function assertPlaybackRequestCurrent(engine: EngineRuntimeHost, generation: number): asserts engine is ActivePlaybackHost {
	if (!playbackRequestIsCurrent(engine, generation)) throw createAbortError();
}

export const enginePlaybackSessionMethods = {
	stop() {
		this[ENGINE_ASSERT_ACTIVE]();
		const frame = playbackSessionStart(this) ?? this.getPositionFrames();
		this[ENGINE_CANCEL_SCRUB]();
		this[ENGINE_HALT_GRAPH]();
		this.masterLoudnessMeter?.setRunning(false);
		this.positionFrame = clampFrame(frame, 0, this.playbackDurationFrames);
		this.playRange = null;
		this[ENGINE_SET_STATE](this.project ? 'stopped' : 'empty');
		this[ENGINE_EMIT_POSITION]();
	},
	[ENGINE_SET_STATE](value) {
		if (value !== 'playing') resetPlaybackFrequencyRange(this);
		if (value === 'playing' && !sessionStarts.has(this)) sessionStarts.set(this, this.playbackStartFrame);
		else if (value !== 'playing' && value !== 'paused') resetPlaybackSession(this);
		if (this.state === value) return;
		this.state = value;
		for (const listener of this.stateListeners) listener(value);
	},
} satisfies EngineRuntimeMethodMap<'stop' | typeof ENGINE_SET_STATE>;

/* SPDX-License-Identifier: AGPL-3.0-only */

import type { TracktionPlaybackBand, TracktionProjectBridge, TracktionTransportView } from './tracktion-project-contract.ts';
import { confirmClockedPlaybackStart, type ClockedPlaybackStartHook } from '../common/editor/engine/clocked-playback-start.ts';
import type { EngineAudioContext } from '../common/editor/engine/public-api.ts';
import { clockedPlaybackStartLeadSeconds } from '../common/editor/recording-start-lead.ts';
import { secondsToSampleFrame } from '../common/editor/timeline-time.ts';

export type StartOnCaptureClock = (sessionId: string, context: EngineAudioContext,
	confirmStartFrame: (latencyFrames: number) => Promise<number>, signal: AbortSignal) => Promise<void>;

export function createTracktionStartGate(context: EngineAudioContext) {
	const frame = new BigInt64Array(new SharedArrayBuffer(BigInt64Array.BYTES_PER_ELEMENT));
	Atomics.store(frame, 0, -1n);
	return {
		shared: frame.buffer,
		release(start: number) {
			if (!Number.isSafeInteger(start) || start <= secondsToSampleFrame(context.currentTime, context.sampleRate, 'enclosingEnd')) {
				throw new RangeError('The Tracktion playback start is no longer in the future.');
			}
			Atomics.store(frame, 0, BigInt(start));
		},
	};
}

export async function confirmTracktionStartFrame(context: EngineAudioContext, time: number, hook?: ClockedPlaybackStartHook): Promise<number> {
	const earliest = Math.max(time, context.currentTime + clockedPlaybackStartLeadSeconds(Boolean(hook)));
	const nextFrame = secondsToSampleFrame(earliest, context.sampleRate, 'enclosingEnd');
	// Recorder confirmations round up. Pick a time inside the last half of
	// that sample interval so integer-sample rescheduling stays exact.
	const candidate = (nextFrame + .75) / context.sampleRate;
	return secondsToSampleFrame(await confirmClockedPlaybackStart(context, candidate, hook), context.sampleRate);
}

const readinessTimeoutMs = 5000;
const waitForReadiness = () => new Promise<void>((resolve) => setTimeout(resolve, 25));
type PlaybackSelection = Readonly<{ start: number; end: number; frequency?: TracktionPlaybackBand }>;

export async function startTracktionPlayback(
	bridge: TracktionProjectBridge,
	sessionId: string,
	selection?: true | PlaybackSelection,
	signal?: AbortSignal,
): Promise<TracktionTransportView> {
	return await startWhenTracktionReady<TracktionTransportView>(bridge, sessionId, async (transport) => {
		const started = selection && selection !== true
			? await bridge.request({ kind: 'playSelection', sessionId, ...selection })
			: await bridge.request({ kind: 'play', sessionId, frame: transport.frame, ...(selection === true ? { withoutLoop: true } : {}) });
		return started.playing ? started : false;
	}, signal);
}

export async function startTracktionScrub(bridge: TracktionProjectBridge, sessionId: string,
	selection: () => PlaybackSelection | null, signal: AbortSignal): Promise<void> {
	await startWhenTracktionReady<true>(bridge, sessionId, async () => {
		const slice = selection();
		if (!slice) return true;
		return (await bridge.request({ kind: 'playSelection', sessionId, ...slice })).playing;
	}, signal);
}

async function startWhenTracktionReady<Result>(bridge: TracktionProjectBridge, sessionId: string,
	start: (transport: TracktionTransportView) => Promise<Result | false>, signal?: AbortSignal): Promise<Result> {
	signal?.throwIfAborted();
	let transport = await bridge.request({ kind: 'prepareOutput', sessionId });
	const readyBy = performance.now() + readinessTimeoutMs;
	let attempted = false;
	for (;;) {
		signal?.throwIfAborted();
		if (transport.ready) {
			attempted = true;
			const started = await start(transport);
			if (started !== false) return started;
		}
		if (performance.now() >= readyBy) break;
		await waitForReadiness();
		signal?.throwIfAborted();
		// Tracktion can reopen a proxy reader between readiness and Play.
		// A refused start suspends browser output, so prepare it again.
		transport = await bridge.request({ kind: transport.ready ? 'prepareOutput' : 'transportStatus', sessionId });
	}
	throw new Error(attempted ? 'Tracktion could not start playback.' : 'Tracktion could not prepare the project audio for playback.');
}

export async function startTracktionRecording(start: () => Promise<TracktionTransportView>): Promise<TracktionTransportView> {
	let transport = await start();
	const readyBy = performance.now() + readinessTimeoutMs;
	while (!transport.recording && performance.now() < readyBy) {
		await waitForReadiness();
		transport = await start();
	}
	if (!transport.recording) throw new Error('Tracktion could not prepare the project audio for recording.');
	return transport;
}

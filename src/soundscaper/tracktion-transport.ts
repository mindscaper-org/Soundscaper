/* SPDX-License-Identifier: AGPL-3.0-only */

import type { TracktionPlaybackBand, TracktionProjectBridge, TracktionTransportView } from './tracktion-project-contract.ts';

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

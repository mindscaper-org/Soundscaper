/* SPDX-License-Identifier: AGPL-3.0-only */

import type { TracktionPlaybackBand, TracktionProjectBridge, TracktionTransportView } from './tracktion-project-contract.ts';

const readinessTimeoutMs = 5000;
const waitForReadiness = () => new Promise<void>((resolve) => setTimeout(resolve, 25));

export async function startTracktionPlayback(
	bridge: TracktionProjectBridge,
	sessionId: string,
	selection?: true | Readonly<{ start: number; end: number; frequency?: TracktionPlaybackBand }>,
): Promise<TracktionTransportView> {
	let transport = await bridge.request({ kind: 'prepareOutput', sessionId });
	const readyBy = performance.now() + readinessTimeoutMs;
	while (!transport.ready && performance.now() < readyBy) {
		await waitForReadiness();
		transport = await bridge.request({ kind: 'transportStatus', sessionId });
	}
	if (!transport.ready) throw new Error('Tracktion could not prepare the project audio for playback.');
	const started = selection && selection !== true
		? await bridge.request({ kind: 'playSelection', sessionId, ...selection })
		: await bridge.request({ kind: 'play', sessionId, frame: transport.frame, ...(selection === true ? { withoutLoop: true } : {}) });
	if (!started.playing) throw new Error('Tracktion could not start playback.');
	return started;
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

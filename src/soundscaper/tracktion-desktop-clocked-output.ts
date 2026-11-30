/* SPDX-License-Identifier: AGPL-3.0-only */

import { raceAbortableRead } from '../common/foundation/abort-race.ts';
import { readParallelStackPreferences } from '../common/editor/engine/parallel-stack-preferences.ts';
import { TRACKTION_BLOCK_FRAMES, TracktionAudioQueue } from './tracktion-audio-queue.ts';
import { TRACKTION_HOSTED_OUTPUT_MAX_BLOCKS } from './tracktion-hosted-output-contract.ts';
import type { TracktionProjectBridge, TracktionProjectCommand } from './tracktion-project-contract.ts';
import { createTracktionStartGate, startTracktionPlayback, type StartOnCaptureClock } from './tracktion-transport.ts';
import { TracktionWebAudio } from './tracktion-web-audio.ts';

type Run = {
	readonly sessionId: string;
	readonly abort: AbortController;
	readonly output: TracktionAudioQueue;
	readonly pipelineFrames: number | undefined;
	ended: boolean;
	timer?: ReturnType<typeof setTimeout>;
};

export function createTracktionDesktopClockedOutput(request: TracktionProjectBridge['request']) {
	const audio = new TracktionWebAudio();
	let active: Run | undefined;

	function stop(sessionId?: string): void {
		if (!active || (sessionId !== undefined && active.sessionId !== sessionId)) return;
		const retiring = active;
		active = undefined;
		retiring.abort.abort();
		clearTimeout(retiring.timer);
		void audio.close().catch(console.error);
	}

	async function fill(run: Run): Promise<void> {
		const blocks = Math.min(TRACKTION_HOSTED_OUTPUT_MAX_BLOCKS, run.output.writableBlocks(run.pipelineFrames));
		if (!blocks) return;
		const { pcm, frames, ended } = await request({ kind: 'readHostedOutput', sessionId: run.sessionId, blocks });
		if (active !== run) return;
		const samples = new Float32Array(pcm);
		const stride = TRACKTION_BLOCK_FRAMES * 2;
		for (let frame = 0, offset = 0; frame < frames; frame += TRACKTION_BLOCK_FRAMES, offset += stride) {
			run.output.writeBlock(samples.subarray(offset, offset + stride), Math.min(TRACKTION_BLOCK_FRAMES, frames - frame));
		}
		run.ended = ended;
	}

	async function pump(run: Run): Promise<void> {
		if (!run.ended) await fill(run);
		if (active !== run) return;
		if (run.ended && run.output.drained) {
			if (await audio.finishPlayback() && active === run) {
				stop(run.sessionId);
				await request({ kind: 'completeHostedPlayback', sessionId: run.sessionId });
			}
			return;
		}
		run.timer = setTimeout(() => {
			void pump(run).catch(async (error: unknown) => {
				if (active !== run) return;
				stop(run.sessionId);
				console.error(error);
				await request({ kind: 'stop', sessionId: run.sessionId }).catch(console.error);
			});
		}, 4);
	}

	const startOnCaptureClock: StartOnCaptureClock = async (sessionId, context, confirmStartFrame, signal) => {
		signal.throwIfAborted();
		stop();
		await audio.prepare(context.sampleRate, context);
		if (signal.aborted) await audio.close();
		signal.throwIfAborted();
		const gate = createTracktionStartGate(context);
		const { enabled, pipelineFrames } = readParallelStackPreferences();
		const run = active = { sessionId, abort: new AbortController(), output: new TracktionAudioQueue(audio.outputBuffer()),
			pipelineFrames: enabled ? pipelineFrames : undefined, ended: false };
		const pending = AbortSignal.any([signal, run.abort.signal]);
		const prepare = ((command: TracktionProjectCommand) => request(command.kind === 'prepareOutput'
			? { ...command, kind: 'prepareHostedOutput', sampleRate: context.sampleRate } : command)) as TracktionProjectBridge['request'];
		try {
			const transport = await startTracktionPlayback({ request: prepare }, sessionId, undefined, pending);
			await fill(run);
			pending.throwIfAborted();
			audio.connect({ output: run.output.shared, startFrame: gate.shared });
			const start = await raceAbortableRead(() => confirmStartFrame(transport.latencyFrames ?? 0), pending, 'immediate');
			pending.throwIfAborted();
			gate.release(start);
			await pump(run);
		} catch (error) {
			if (active === run) {
				stop(sessionId);
				await request({ kind: 'stop', sessionId }).catch(() => undefined);
			}
			throw error;
		}
	};
	return { startOnCaptureClock, stop };
}

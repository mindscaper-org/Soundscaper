/* SPDX-License-Identifier: AGPL-3.0-only */

import { publishParallelStackStatus, readParallelStackPreferences, readParallelStackStatus } from '../common/editor/engine/parallel-stack-preferences.ts';
import type { TracktionProjectCommand, TracktionProjectReply } from './tracktion-project-contract.ts';

type WorkerCommand = Extract<TracktionProjectCommand, { kind: 'setPlaybackWorkers' }>;

/** Apply the application preference to the stopped playback Edit, including a reused Edit. */
export function createTracktionPlaybackWorkers(engine: object, request: (command: WorkerCommand) => Promise<TracktionProjectReply<WorkerCommand>>,
	preferences = readParallelStackPreferences) {
	let applied: { sessionId: string; workers: number; workerCount: number } | undefined;
	return {
		async prepare(sessionId: string, signal: AbortSignal): Promise<void> {
			signal.throwIfAborted();
			const { enabled, workerLimit } = preferences();
			const workers = enabled ? workerLimit === 'auto' ? 8 : workerLimit : 0;
			if (applied?.sessionId === sessionId && applied.workers === workers) return;
			const { workerCount } = await request({ kind: 'setPlaybackWorkers', sessionId, workers });
			signal.throwIfAborted();
			applied = { sessionId, workers, workerCount };
		},
		started(sampleRate: number): void {
			if (applied?.workers) publishParallelStackStatus(engine, { state: 'active', workerCount: applied.workerCount, sampleRate });
			else if (readParallelStackStatus(engine).state !== 'off') publishParallelStackStatus(engine, { state: 'off' });
		},
		stopped(): void {
			if (readParallelStackStatus(engine).state === 'active') publishParallelStackStatus(engine, { state: 'ready' });
		},
	};
}

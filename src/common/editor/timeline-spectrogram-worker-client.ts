/* SPDX-License-Identifier: AGPL-3.0-only */

import { runOneShotWorkerTask, type OneShotWorkerPort } from './one-shot-worker-task.ts';
import type { TimelineSpectrogramWorkerTile, TimelineSpectrogramTileColumns } from './timeline-spectrogram-worker-runtime.ts';

// The timeline queue runs up to two analyses concurrently. Keep their FFT
// runtimes available between tiles and nearby gestures.
const MAXIMUM_IDLE_WORKERS = 2;
const WORKER_IDLE_TIMEOUT_MS = 10_000;
const idleWorkers = new Map<OneShotWorkerPort, () => void>();

function acquireWorker(): OneShotWorkerPort {
	const entry = idleWorkers.entries().next().value;
	if (entry) {
		const [worker, detach] = entry;
		detach();
		return worker;
	}
	return new Worker(new URL('./timeline-spectrogram-worker-entry.ts', import.meta.url),
		{ type: 'module', name: 'soundscaper-timeline-spectrum' }) as unknown as OneShotWorkerPort;
}

function releaseWorker(worker: OneShotWorkerPort, completed: boolean): void {
	if (!completed || idleWorkers.size >= MAXIMUM_IDLE_WORKERS) {
		worker.terminate();
		return;
	}
	const retire = (): void => {
		detach();
		worker.terminate();
	};
	const detach = (): void => {
		clearTimeout(timer);
		worker.removeEventListener('error', retire);
		worker.removeEventListener('messageerror', retire);
		idleWorkers.delete(worker);
	};
	const timer = setTimeout(retire, WORKER_IDLE_TIMEOUT_MS);
	idleWorkers.set(worker, detach);
	worker.addEventListener('error', retire);
	worker.addEventListener('messageerror', retire);
}

/** Borrow PCM: only owned exact-span copies cross the transfer boundary. */
export function analyzeTimelineSpectrogramTileInWorker(
	request: TimelineSpectrogramWorkerTile,
	client: Readonly<{ signal?: AbortSignal; workerFactory?: () => OneShotWorkerPort }> = {},
): Promise<TimelineSpectrogramTileColumns> {
	client.signal?.throwIfAborted();
	const channels = request.channels.map(channel => channel.slice());
	return runOneShotWorkerTask<TimelineSpectrogramTileColumns>({ ...request, channels, type: 'timeline-spectrogram/v1' },
		client.workerFactory ?? acquireWorker, {
			signal: client.signal,
			transfer: channels.map(channel => channel.buffer as ArrayBuffer),
			releaseWorker: client.workerFactory ? undefined : releaseWorker,
		});
}

/* SPDX-License-Identifier: AGPL-3.0-only */

const MAXIMUM_RETAINED_WORKERS = 8;
const STOP_ACK_TIMEOUT_MS = 1_000;
const IDLE_TIMEOUT_MS = 10_000;

interface RetainedWorker {
	readonly index: number;
	ready: boolean;
	detach(terminate: boolean): void;
}

const pools = new WeakMap<AbortSignal, ReturnType<typeof createWorkerPool>>();

export function parallelStackWorkerPool(owner: AbortSignal) {
	let pool = pools.get(owner);
	if (!pool) { pool = createWorkerPool(owner); pools.set(owner, pool); }
	return pool;
}

function createWorkerPool(owner: AbortSignal) {
	const retained = new Map<Worker, RetainedWorker>();
	owner.addEventListener('abort', () => {
		for (const entry of retained.values()) entry.detach(true);
	}, { once: true });
	return {
		take(index: number): Worker | undefined {
			for (const [worker, entry] of retained) {
				if (entry.ready && entry.index === index) { entry.detach(false); return worker; }
			}
			return undefined;
		},
		retire(worker: Worker, index: number, generation: number, acknowledged: boolean): void {
			if (owner.aborted || retained.size >= MAXIMUM_RETAINED_WORKERS) { worker.terminate(); return; }
			let timer: ReturnType<typeof setTimeout>;
			const terminate = (): void => entry.detach(true);
			const receive = (event: MessageEvent<unknown>): void => {
				const data = event.data;
				if (!data || typeof data !== 'object' || !('type' in data)) return;
				if (data.type === 'error' || data.type === 'fault') { terminate(); return; }
				if (entry.ready || data.type !== 'stopped' || !('generation' in data) || data.generation !== generation
					|| !('workerIndex' in data) || data.workerIndex !== index) return;
				entry.ready = true;
				clearTimeout(timer);
				timer = setTimeout(terminate, IDLE_TIMEOUT_MS);
			};
			const entry: RetainedWorker = { index, ready: acknowledged, detach(terminateWorker) {
				clearTimeout(timer);
				worker.removeEventListener('message', receive);
				worker.removeEventListener('error', terminate);
				worker.removeEventListener('messageerror', terminate);
				retained.delete(worker);
				if (terminateWorker) worker.terminate();
			} };
			retained.set(worker, entry);
			timer = setTimeout(terminate, acknowledged ? IDLE_TIMEOUT_MS : STOP_ACK_TIMEOUT_MS);
			worker.addEventListener('message', receive);
			worker.addEventListener('error', terminate);
			worker.addEventListener('messageerror', terminate);
		},
	};
}

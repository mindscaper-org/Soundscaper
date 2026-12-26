/* SPDX-License-Identifier: AGPL-3.0-only */

/** One bounded SDF1 helper exchange. */

import type { ChildProcessWithoutNullStreams, SpawnOptionsWithoutStdio } from 'node:child_process';

import { isSoundscaperDeliveryFilesystemSnapshot } from './soundscaper-delivery-filesystem-authority.ts';
import {
	awaitDeliveryFilesystemRequest,
	deliveryFilesystemRequestTimeout,
} from './soundscaper-delivery-filesystem-deadline.ts';
import {
	DELIVERY_FILESYSTEM_HEADER_BYTES as HEADER_BYTES,
	DELIVERY_FILESYSTEM_MAGIC as MAGIC,
	DELIVERY_FILESYSTEM_MAXIMUM_CONTROL_BYTES as MAXIMUM_CONTROL_BYTES,
	DELIVERY_FILESYSTEM_VERSION as VERSION,
	DeliveryFilesystemFrameReader,
} from './soundscaper-delivery-filesystem-frame-reader.ts';

export const MAXIMUM_CHUNK_BYTES = 4 * 1024 * 1024;
const ERROR = 0xff;
const HELPER_SHUTDOWN_WAIT_MS = 2_000;

export const OP = Object.freeze({
	init: 0x01, data: 0x02, seal: 0x03, publish: 0x04, abort: 0x05, patch: 0x06, recover: 0x07,
	inspectFinal: 0x08,
	ready: 0x81, acknowledged: 0x82, sealed: 0x83, published: 0x84, aborted: 0x85,
	recovered: 0x87, finalInspection: 0x88,
});

export type SpawnProcess = (command: string, args: readonly string[], options: SpawnOptionsWithoutStdio) => ChildProcessWithoutNullStreams;

export class FramedPeer {
	readonly #child: ChildProcessWithoutNullStreams;
	readonly #reader: DeliveryFilesystemFrameReader;
	readonly #requestTimeoutMs: number | null;
	readonly #decodeProcessError: (payload: Buffer) => Error;
	#requestId = 0;
	#closing: Promise<void> | undefined;
	#failed = false;
	#pending = false;
	#requestFinished: { readonly promise: Promise<void>; readonly resolve: () => void } | undefined;

	constructor(
		child: ChildProcessWithoutNullStreams,
		requestTimeoutMs: number | null,
		decodeProcessError: (payload: Buffer) => Error,
	) {
		this.#child = child;
		this.#reader = new DeliveryFilesystemFrameReader(child.stdout);
		this.#requestTimeoutMs = requestTimeoutMs;
		this.#decodeProcessError = decodeProcessError;
		child.on('error', (error) => { this.#fail(error); });
		child.stdin.on('error', (error) => { this.#fail(error); });
	}

	async request(opcode: number, payload: Uint8Array, expectedOpcode: number): Promise<unknown> {
		if (this.#closing) throw new Error('Soundscaper delivery filesystem helper is closed.');
		if (this.#failed) throw new Error('Soundscaper delivery filesystem helper has failed.');
		if (this.#pending) throw new Error('Soundscaper delivery filesystem helper already has a request in flight.');
		if (payload.byteLength > (opcode === OP.data ? MAXIMUM_CHUNK_BYTES : MAXIMUM_CONTROL_BYTES)) {
			throw new RangeError('Soundscaper delivery filesystem helper payload is too large.');
		}
		const requestId = ++this.#requestId;
		this.#pending = true;
		const exchange = (async () => {
			await writeFrame(this.#child, opcode, requestId, payload);
			return this.#reader.read();
		})();
		try {
			const response = await awaitDeliveryFilesystemRequest(
				exchange,
				deliveryFilesystemRequestTimeout(
					opcode === OP.data || opcode === OP.patch || opcode === OP.seal || opcode === OP.publish
						|| opcode === OP.recover || opcode === OP.inspectFinal,
					this.#requestTimeoutMs,
				),
				(error) => this.#fail(error),
			);
			if (response.requestId !== requestId) throw new Error('Soundscaper delivery helper response lost synchronization.');
			if (response.opcode === ERROR) throw this.#decodeProcessError(response.payload);
			if (response.opcode !== expectedOpcode) throw new Error('Soundscaper delivery helper returned the wrong response.');
			return response.payload.byteLength ? parseJson(response.payload) : Object.freeze({});
		} catch (error) {
			this.#fail(error instanceof Error ? error : new Error(String(error)));
			throw error;
		} finally {
			this.#pending = false;
			this.#requestFinished?.resolve();
			this.#requestFinished = undefined;
		}
	}

	waitForCurrentRequest(): Promise<void> {
		if (!this.#pending) return Promise.resolve();
		if (!this.#requestFinished) {
			let resolve!: () => void;
			const promise = new Promise<void>(finish => { resolve = finish; });
			this.#requestFinished = { promise, resolve };
		}
		return this.#requestFinished.promise;
	}

	#fail(error: Error): void {
		if (this.#failed) return;
		this.#failed = true;
		this.#reader.fail(error);
		try { this.#child.kill('SIGKILL'); } catch { /* process never spawned */ }
	}

	close(): Promise<void> {
		return this.#closing ??= Promise.resolve().then(() => this.#close());
	}

	async #close(): Promise<void> {
		this.#child.stdin.end();
		// A failed request already signaled the helper. A spawned process still owns its handles until exit.
		if (this.#failed && this.#child.pid === undefined) return;
		if (this.#child.exitCode === null && this.#child.signalCode === null) {
			await new Promise<void>((resolve, reject) => {
				const finish = (error?: Error) => {
					clearTimeout(timer);
					this.#child.off('exit', onExit);
					if (error) reject(error);
					else resolve();
				};
				const onExit = () => { finish(); };
				let timer = setTimeout(() => {
					timer = setTimeout(() => {
						finish(new Error('Soundscaper delivery filesystem helper did not exit after forced termination.'));
					}, HELPER_SHUTDOWN_WAIT_MS);
					timer.unref?.();
					try { this.#child.kill('SIGKILL'); }
					catch (error) { finish(new Error('Soundscaper delivery filesystem helper could not be terminated.', { cause: error })); }
				}, HELPER_SHUTDOWN_WAIT_MS);
				timer.unref?.();
				this.#child.once('exit', onExit);
			});
		}
	}
}

export function startPeer(
	spawnProcess: SpawnProcess,
	executablePath: string,
	args: string[],
	requestTimeoutMs: number | null,
	decodeProcessError: (payload: Buffer) => Error,
): FramedPeer {
	const child = spawnProcess(executablePath, args, {
		stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
	});
	let stderrBytes = 0;
	child.stderr.on('data', (chunk: Buffer) => {
		stderrBytes += chunk.byteLength;
		if (stderrBytes > MAXIMUM_CONTROL_BYTES) child.stderr.destroy();
	});
	return new FramedPeer(child, requestTimeoutMs, decodeProcessError);
}

async function writeFrame(
	child: ChildProcessWithoutNullStreams, opcode: number, requestId: number, payload: Uint8Array,
): Promise<void> {
	const snapshot = isSoundscaperDeliveryFilesystemSnapshot(payload);
	const value = Buffer.allocUnsafe(HEADER_BYTES + (snapshot ? 0 : payload.byteLength));
	MAGIC.copy(value, 0);
	value[4] = VERSION;
	value[5] = opcode;
	value.writeUInt16BE(0, 6);
	value.writeUInt32BE(requestId, 8);
	value.writeUInt32BE(payload.byteLength, 12);
	if (!snapshot) value.set(payload, HEADER_BYTES);
	await new Promise<void>((resolve, reject) => {
		const complete = (error?: Error | null) => {
			if (error) reject(error);
			else resolve();
		};
		if (!snapshot) {
			child.stdin.write(value, complete);
			return;
		}
		child.stdin.cork();
		try {
			child.stdin.write(value, (error) => { if (error) reject(error); });
			child.stdin.write(payload, complete);
		} finally { child.stdin.uncork(); }
	});
}

export function parseJson(value: Buffer): unknown {
	try { return JSON.parse(value.toString('utf8')); }
	catch { throw new Error('Soundscaper delivery helper returned invalid JSON.'); }
}

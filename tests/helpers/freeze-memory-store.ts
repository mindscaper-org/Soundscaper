/* SPDX-License-Identifier: AGPL-3.0-only */

import type { StorageRecord } from '../../src/common/editor/storage/media-records.ts';
import type { SourcePcmReadSession } from '../../src/common/editor/storage/source-read-repository.ts';
import type { AudioSourceWriter } from '../../src/common/editor/storage/source-write-repository.ts';

interface StoredPcm {
	readonly metadata: StorageRecord;
	readonly chunks: readonly Readonly<{
		readonly index: number;
		readonly frames: number;
		readonly channels: readonly Float32Array[];
	}>[];
}

export class MemoryFreezeStore {
	readonly #sources = new Map<string, StoredPcm>();
	#token = 0;
	#discardFailure: Error | null = null;
	#metadataGate: Readonly<{ started: ReturnType<typeof deferred>; continuation: ReturnType<typeof deferred> }> | null = null;

	seed(id: string, channels: readonly Float32Array[]): void {
		this.#sources.set(id, this.#stored(id, channels, `seed-${String(++this.#token)}`, {}));
	}

	has(id: string): boolean { return this.#sources.has(id); }
	failNextDiscard(error: Error): void { this.#discardFailure = error; }
	deferNextMetadata(): Readonly<{ started: Promise<void>; resolve(): void }> {
		const started = deferred();
		const continuation = deferred();
		this.#metadataGate = Object.freeze({ started, continuation });
		return Object.freeze({ started: started.promise, resolve: continuation.resolve });
	}

	async getSourceMetadata(id: string): Promise<StorageRecord | null> {
		const gate = this.#metadataGate;
		if (gate) {
			this.#metadataGate = null;
			gate.started.resolve();
			await gate.continuation.promise;
		}
		return this.#sources.get(id)?.metadata ?? null;
	}

	async *readSourceChunks(id: string): AsyncIterable<StoredPcm['chunks'][number]> {
		const source = this.#sources.get(id);
		if (!source) throw new Error(`Missing source ${id}`);
		for (const chunk of source.chunks) yield chunk;
	}

	async readSourceChunk(id: string, index: number): Promise<StoredPcm['chunks'][number]> {
		const chunk = this.#sources.get(id)?.chunks[index];
		if (!chunk) throw new Error(`Missing source chunk ${id}:${String(index)}`);
		return chunk;
	}

	openSourceReadSession(id: string): SourcePcmReadSession | null {
		if (!this.#sources.has(id)) return null;
		return {
			chunk: (index: number) => this.readSourceChunk(id, index),
			release: () => Promise.resolve(),
		};
	}

	async beginSourceWrite(id: string, metadata: Record<string, unknown>): Promise<AudioSourceWriter> {
		const chunks: Float32Array[][] = [];
		let framesWritten = 0;
		let closed = false;
		return {
			get framesWritten() { return framesWritten; },
			async write(inputChannels: unknown, { signal }: { signal?: AbortSignal } = {}) {
				if (closed) throw new Error('writer closed');
				if (signal?.aborted) throw signal.reason;
				if (!Array.isArray(inputChannels)
					|| inputChannels.some((channel) => !(channel instanceof Float32Array))) {
					throw new TypeError('test PCM channels are required');
				}
				const channels = inputChannels as readonly Float32Array[];
				const snapshot = channels.map((channel) => channel.slice());
				chunks.push(snapshot);
				framesWritten += snapshot[0]?.length ?? 0;
			},
			commit: async (
				extra: Record<string, unknown> = {},
				options: { signal?: AbortSignal; ifAbsent?: boolean } = {},
			) => {
				if (closed) throw new Error('writer closed');
				if (options.signal?.aborted) throw options.signal.reason;
				closed = true;
				if (options.ifAbsent && this.#sources.has(id)) throw new Error('source collision');
				const channels = chunks[0]!.map((_channel, channelIndex) => {
					const joined = new Float32Array(framesWritten);
					let offset = 0;
					for (const chunk of chunks) {
						joined.set(chunk[channelIndex]!, offset);
						offset += chunk[channelIndex]!.length;
					}
					return joined;
				});
				const stored = this.#stored(id, channels, `write-${String(++this.#token)}`, { ...metadata, ...extra });
				this.#sources.set(id, stored);
				return stored.metadata;
			},
			abort: async () => { closed = true; },
		};
	}

	async discardSourceIfCurrent(authority: StorageRecord): Promise<boolean> {
		if (this.#discardFailure) {
			const failure = this.#discardFailure;
			this.#discardFailure = null;
			throw failure;
		}
		const current = this.#sources.get(String(authority.id));
		if (!current || current.metadata.sourceToken !== authority.sourceToken) return false;
		this.#sources.delete(String(authority.id));
		return true;
	}

	#stored(
		id: string,
		channels: readonly Float32Array[],
		sourceToken: string,
		extra: Record<string, unknown>,
	): StoredPcm {
		const frameCount = channels[0]?.length ?? 0;
		const chunkFrames = 65_536;
		const chunks = Object.freeze(Array.from(
			{ length: Math.ceil(frameCount / chunkFrames) },
			(_, index) => {
				const start = index * chunkFrames;
				const end = Math.min(frameCount, start + chunkFrames);
				return Object.freeze({
					index, frames: end - start,
					channels: Object.freeze(channels.map((channel) => channel.slice(start, end))),
				});
			},
		));
		return Object.freeze({
			metadata: Object.freeze({
				...extra, id, storage: 'memory-test', sourceToken,
				frameCount, channelCount: channels.length,
				sampleRate: Number(extra.sampleRate ?? 48_000), chunkFrames,
			}),
			chunks,
		});
	}
}

export function deferred(): Readonly<{ promise: Promise<void>; resolve(): void }> {
	let settle = (): void => undefined;
	const promise = new Promise<void>((resolve) => { settle = resolve; });
	return Object.freeze({ promise, resolve: () => settle() });
}

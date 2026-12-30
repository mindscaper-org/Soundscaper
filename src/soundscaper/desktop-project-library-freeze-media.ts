/* SPDX-License-Identifier: AGPL-3.0-only */

import type { ScapeArchiveEntry } from '../common/scape/archive-envelope.ts';
import { SCAPE_ARCHIVE_LIMITS } from '../common/scape/archive-limits.ts';
import { confirmFileSizeWarning, type FileSizeWarningOptions } from '../common/editor/controller/shared/file-size-warning.ts'
import { aggregateScapeErrors, throwIfScapeAborted } from '../common/scape/abort.ts'
import { createDigest as createScapeDigest, hex as scapeHex } from '../common/media/bytes.ts';
import { extractScapeAudio, scapeAudioSourceLayout, scapeAudioSourceStream } from '../common/editor/scape-archive-media.ts';
import { verifyScapeExtractedAsset } from '../common/scape/asset-bytes.ts';
import { ScapeAudioChunkBudget } from '../common/editor/scape-expanded-byte-budget.ts';
import { ScapeExpandedByteBudget } from '../common/scape/expanded-byte-budget.ts';
import type { StorageRecord } from '../common/editor/storage/media-records.ts'
import type { AudioSourceWriter } from '../common/editor/storage/source-write-repository.ts'
import type { SoundscaperProject } from './editor-project-validation.ts'
import {
	SOUNDSCAPER_DESKTOP_MAXIMUM_CHUNK_BYTES,
	validateSoundscaperDesktopBodyChunk,
	type SoundscaperDesktopBody,
	type SoundscaperDesktopBundleSnapshot,
	type SoundscaperDesktopRendererBridge,
} from './desktop-project-library-renderer-contract.ts'
import { createDesktopFreezeSourceReader, type DesktopFreezeSourceReader, type DesktopFreezeSource } from './desktop-project-library-freeze-sources.ts'
import { isNonArrayObject } from '../common/foundation/non-array-object.ts';
import { byteViewOf } from '../common/foundation/data-view.ts';

const NATIVE_LITTLE_ENDIAN = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1

export interface SoundscaperDesktopFreezeStore {
	getSourceMetadata(sourceId: string): PromiseLike<unknown> | unknown
	readSourceChunks(
		sourceId: string,
		options?: Readonly<{ signal?: AbortSignal }>,
	): AsyncIterable<readonly Float32Array[] | Readonly<{ channels?: readonly Float32Array[] }>>
	beginSourceWrite(sourceId: string, metadata?: Record<string, unknown>): Promise<AudioSourceWriter>
	discardSourceIfCurrent(source: StorageRecord): PromiseLike<boolean> | boolean
}

export interface SoundscaperDesktopFreezeAcquisition {
	readonly acquiredBodyCount: number
	commit(): void
	rollback(): Promise<void>
}

/** Acquire every declared freeze body before publishing its exact shadow. */
export async function acquireSoundscaperDesktopFreezeBodies(
	snapshot: Readonly<SoundscaperDesktopBundleSnapshot>,
	bridge: Pick<SoundscaperDesktopRendererBridge, 'readBodyChunk'>,
	store: SoundscaperDesktopFreezeStore,
	signal?: AbortSignal,
	options: FileSizeWarningOptions = {},
): Promise<SoundscaperDesktopFreezeAcquisition> {
	signal ??= options.signal ?? undefined
	throwIfScapeAborted(signal)
	const assertCurrent = (): void => {
		throwIfScapeAborted(signal)
		options.assertCurrent?.()
	}
	const sourceFor = createDesktopFreezeSourceReader(snapshot.project, snapshot.bundle.bodies)
	await confirmFileSizeWarning(freezeBodyBytes(snapshot.bundle.bodies, sourceFor),
		SCAPE_ARCHIVE_LIMITS.maximumExpandedBytes, 'Desktop project media', { ...options, signal })
	const sharedStorageKeys = repeatedFreezeStorageKeys(snapshot.bundle.bodies)
	const verifiedStoredBodies = new Set<string>()
	const acquired: StorageRecord[] = []
	let committed = false
	let cleanup: Promise<void> | null = null
	const discard = async (): Promise<void> => {
		const failures: unknown[] = []
		for (const record of acquired.reverse()) {
			try { await store.discardSourceIfCurrent(record) }
			catch (error) { failures.push(error) }
		}
		if (failures.length === 1) throw failures[0]
		if (failures.length > 1) {
			throw new AggregateError(failures, 'Soundscaper desktop freeze-body rollback failed.')
		}
	}
	const rollback = (): Promise<void> => {
		if (cleanup) return cleanup
		if (committed) return Promise.resolve()
		cleanup = Promise.resolve().then(discard)
		return cleanup
	}
	try {
		for (const body of snapshot.bundle.bodies) {
			assertCurrent()
			const source = sourceFor(body)
			const metadata = await store.getSourceMetadata(body.storageKey)
			assertCurrent()
			if (metadata !== null && metadata !== undefined) {
				assertStoredBodyGeometry(source, body, metadata)
				const generation = indexedFreezeGeneration(metadata)
				const receipt = generation !== null && sharedStorageKeys.has(body.storageKey)
					? JSON.stringify([body.byteLength, body.sha256, generation]) : null
				if (receipt !== null && verifiedStoredBodies.has(receipt)) continue
				await assertStoredBody(source, body, store, assertCurrent, signal)
				if (generation !== null) {
					const current = await store.getSourceMetadata(body.storageKey)
					assertCurrent()
					if (indexedFreezeGeneration(current) !== generation) {
						throw new Error(`Recipient-local freeze source ${body.sourceId} changed generation during verification.`)
					}
					if (receipt !== null) verifiedStoredBodies.add(receipt)
				}
				continue
			}
			acquired.push(await acquireBody(snapshot, source, body, bridge, store, assertCurrent, signal))
		}
		assertCurrent()
		return Object.freeze({
			acquiredBodyCount: acquired.length,
			commit() { committed = true },
			rollback,
		})
	} catch (error) {
		try { await rollback() }
		catch (cleanupError) {
			throw aggregateScapeErrors(
				error, [cleanupError],
				'Soundscaper desktop freeze-body acquisition and rollback failed.',
			)
		}
		throw error
	}
}

/** Stream one canonical local freeze body, refusing geometry, length, or digest drift. */
export async function streamSoundscaperDesktopFreezeBody(
	project: SoundscaperProject,
	body: Readonly<SoundscaperDesktopBody>,
	store: Pick<SoundscaperDesktopFreezeStore, 'readSourceChunks'>,
	onChunk: (offset: number, bytes: Uint8Array, final: boolean) => PromiseLike<void> | void,
	signal?: AbortSignal,
): Promise<void> {
	return streamFreezeBody(createDesktopFreezeSourceReader(project), body, store, onChunk, signal)
}

async function streamFreezeBody(
	sourceFor: DesktopFreezeSourceReader,
	body: Readonly<SoundscaperDesktopBody>,
	store: Pick<SoundscaperDesktopFreezeStore, 'readSourceChunks'>,
	onChunk: (offset: number, bytes: Uint8Array, final: boolean) => PromiseLike<void> | void,
	signal?: AbortSignal,
): Promise<void> {
	const source = sourceFor(body)
	const digest = createScapeDigest()
	let emitted = 0
	const reader = scapeAudioSourceStream(
		store,
		source,
		digest,
		(length) => { emitted += length },
		signal,
	).getReader()
	let delivered = 0
	try {
		while (true) {
			throwIfScapeAborted(signal)
			const next = await reader.read()
			if (next.done) break
			for (let offset = 0; offset < next.value.byteLength;) {
				const length = Math.min(
					SOUNDSCAPER_DESKTOP_MAXIMUM_CHUNK_BYTES,
					next.value.byteLength - offset,
				)
				const bytes = length === next.value.byteLength ? next.value : next.value.subarray(offset, offset + length)
				if (delivered + bytes.byteLength > body.byteLength) {
					throw new Error('The local freeze body exceeded its exact desktop descriptor.')
				}
				await onChunk(delivered, bytes, delivered + bytes.byteLength === body.byteLength)
				throwIfScapeAborted(signal)
				delivered += bytes.byteLength
				offset += bytes.byteLength
			}
		}
	} catch (primary) {
		await cancelFreezeRead(reader, primary)
	} finally {
		reader.releaseLock()
	}
	if (emitted !== body.byteLength || delivered !== body.byteLength
		|| scapeHex(digest.digest()) !== body.sha256) {
		throw new Error('The local freeze body changed before desktop publication.')
	}
}

/** Share one source and alternate alias index for a detached publication snapshot. */
export function prepareSoundscaperDesktopFreezeUpload(
	project: SoundscaperProject, bodies: readonly Readonly<SoundscaperDesktopBody>[],
) {
	const sourceFor = createDesktopFreezeSourceReader(project)
	return Object.freeze({
		byteLength: freezeBodyBytes(bodies, sourceFor),
		stream: streamFreezeBody.bind(undefined, sourceFor),
	})
}

function freezeBodyBytes(bodies: readonly Readonly<SoundscaperDesktopBody>[], sourceFor: DesktopFreezeSourceReader): number {
	const bytes = new ScapeExpandedByteBudget(Number.MAX_SAFE_INTEGER)
	const chunks = new ScapeAudioChunkBudget()
	for (const body of bodies) {
		const source = sourceFor(body)
		const layout = scapeAudioSourceLayout(source)
		if (body.byteLength !== layout.archiveBytes) throw new Error('A freeze body changed its exact descriptor length.')
		bytes.consume(layout.archiveBytes, body.sourceId)
		chunks.consumeMany(layout.chunkCount, body.sourceId)
	}
	return bytes.usedBytes
}

function repeatedFreezeStorageKeys(bodies: readonly Readonly<SoundscaperDesktopBody>[]): ReadonlySet<string> {
	const seen = new Set<string>()
	const repeated = new Set<string>()
	for (const { storageKey } of bodies) {
		if (seen.has(storageKey)) repeated.add(storageKey)
		else seen.add(storageKey)
	}
	return repeated
}

function assertStoredBodyGeometry(source: DesktopFreezeSource, body: Readonly<SoundscaperDesktopBody>, metadataValue: unknown): void {
	const metadata = record(metadataValue, `stored freeze source ${body.storageKey}`)
	if (metadata.id !== body.storageKey
		|| metadata.frameCount !== source.frameCount
		|| metadata.channelCount !== source.channelCount
		|| metadata.chunkFrames !== source.chunkFrames
		|| metadata.sampleRate !== source.sampleRate) {
		throw new Error(`Recipient-local freeze source ${body.sourceId} conflicts with its desktop body.`)
	}
}

/** IndexedDB PCM chunks are immutable under their committed writer generation. */
function indexedFreezeGeneration(value: unknown): string | null {
	if (!isNonArrayObject(value)) return null
	const metadata = value as Readonly<Record<string, unknown>>
	if (metadata.storage !== 'indexeddb-chunks' || metadata.baseSourceId != null || metadata.path != null
		|| metadata.pcmEncodingVersion !== 1 || typeof metadata.sourceToken !== 'string' || !metadata.sourceToken) return null
	return JSON.stringify([metadata.id, metadata.sourceToken, metadata.frameCount, metadata.channelCount,
		metadata.chunkFrames, metadata.chunkCount, metadata.sampleRate])
}

async function assertStoredBody(
	source: DesktopFreezeSource,
	body: Readonly<SoundscaperDesktopBody>,
	store: Pick<SoundscaperDesktopFreezeStore, 'readSourceChunks'>,
	assertCurrent: () => void,
	signal?: AbortSignal,
): Promise<void> {
	assertCurrent()
	const layout = scapeAudioSourceLayout(source)
	const chunkBudget = new ScapeAudioChunkBudget()
	const digest = createScapeDigest()
	const header = new Uint8Array(4)
	const headerView = new DataView(header.buffer)
	const cursor = store.readSourceChunks(source.storageKey || source.id, { signal })[Symbol.asyncIterator]()
	let frames = 0
	try {
		for (;;) {
			assertCurrent()
			const chunk = await cursor.next()
			assertCurrent()
			if (chunk.done) break
			const channels = Array.isArray(chunk.value) ? chunk.value as readonly Float32Array[]
				: (chunk.value as Readonly<{ channels?: readonly Float32Array[] }>).channels
			if (!channels?.length || channels.length !== layout.channelCount || !channels.every(channel => channel instanceof Float32Array)) {
				throw new Error(`Stored PCM for ${source.id} is invalid.`)
			}
			const count = channels[0]!.length
			if (!channels.every(channel => channel.length === count)) throw new Error(`Stored PCM for ${source.id} is not aligned.`)
			const expected = Math.min(layout.chunkFrames, layout.frameCount - frames)
			if (expected < 1 || count !== expected) throw new Error(`Stored PCM for ${source.id} has noncanonical PCM chunk geometry.`)
			chunkBudget.consume(source.id)
			headerView.setUint32(0, count, true)
			digest.update(header)
			// The hash consumes these planes synchronously, before the cursor can advance.
			for (const channel of channels) digest.update(canonicalFreezePlaneBytes(channel))
			frames += count
		}
	} catch (primary) {
		try { await cursor.return?.() }
		catch (cleanup) {
			if (cleanup !== primary) throw aggregateScapeErrors(primary, [cleanup], 'Scape audio streaming and source cleanup both failed.')
		}
		throw primary
	}
	if (frames !== layout.frameCount) throw new Error(`Stored PCM for ${source.id} ended before its declared frame count.`)
	if (layout.archiveBytes !== body.byteLength || scapeHex(digest.digest()) !== body.sha256) {
		throw new Error(`Recipient-local freeze source ${body.sourceId} changed canonical PCM bytes.`)
	}
}

function canonicalFreezePlaneBytes(channel: Float32Array): Uint8Array {
	if (NATIVE_LITTLE_ENDIAN) {
		const view = byteViewOf(channel)
		return channel.buffer instanceof ArrayBuffer ? view : view.slice()
	}
	const bytes = new Uint8Array(channel.byteLength)
	const view = new DataView(bytes.buffer)
	for (const [index, sample] of channel.entries()) view.setFloat32(index * Float32Array.BYTES_PER_ELEMENT, sample, true)
	return bytes
}

async function cancelFreezeRead(reader: ReadableStreamDefaultReader<Uint8Array>, primary: unknown): Promise<never> {
	try { await reader.cancel(primary) }
	catch (cleanup) {
		if (cleanup !== primary) throw aggregateScapeErrors(primary, [cleanup], 'Desktop freeze PCM streaming and cleanup failed.')
	}
	throw primary
}

async function acquireBody(
	snapshot: Readonly<SoundscaperDesktopBundleSnapshot>,
	source: DesktopFreezeSource,
	body: Readonly<SoundscaperDesktopBody>,
	bridge: Pick<SoundscaperDesktopRendererBridge, 'readBodyChunk'>,
	store: Pick<SoundscaperDesktopFreezeStore, 'beginSourceWrite'>,
	assertCurrent: () => void,
	signal?: AbortSignal,
): Promise<StorageRecord> {
	const writer = await store.beginSourceWrite(body.storageKey, {
		name: source.name,
		mimeType: source.mimeType,
		sampleRate: source.sampleRate,
		channelCount: source.channelCount,
		chunkFrames: source.chunkFrames,
	})
	try {
		const extracted = await extractScapeAudio(
			bodyEntry(snapshot, body, bridge, assertCurrent), writer, source, signal,
		)
		verifyScapeExtractedAsset(
			{ entry: body.bindingId, size: body.byteLength, sha256: body.sha256 },
			extracted.digest,
			extracted.size,
			`Soundscaper freeze source ${body.sourceId}`,
		)
		assertCurrent()
		return await writer.commit({
			sampleRate: source.sampleRate,
			channelCount: source.channelCount,
			chunkFrames: source.chunkFrames,
		}, { signal, ifAbsent: true })
	} catch (error) {
		try { await writer.abort() }
		catch (cleanupError) {
			throw new AggregateError(
				[error, cleanupError],
				'Soundscaper desktop freeze-body write and cleanup failed.',
			)
		}
		throw error
	}
}

function bodyEntry(
	snapshot: Readonly<SoundscaperDesktopBundleSnapshot>,
	body: Readonly<SoundscaperDesktopBody>,
	bridge: Pick<SoundscaperDesktopRendererBridge, 'readBodyChunk'>,
	assertCurrent: () => void,
): ScapeArchiveEntry {
	return Object.freeze({
		filename: body.bindingId,
		directory: false,
		encrypted: false,
		compressionMethod: 0,
		compressedSize: body.byteLength,
		uncompressedSize: body.byteLength,
		async getData(writable: WritableStream<Uint8Array>) {
			const writer = writable.getWriter()
			try {
				for (let offset = 0; offset < body.byteLength;) {
					assertCurrent()
					const length = Math.min(
						SOUNDSCAPER_DESKTOP_MAXIMUM_CHUNK_BYTES,
						body.byteLength - offset,
					)
					const raw = await bridge.readBodyChunk({
						projectId: snapshot.bundle.project.projectId,
						metadataRevision: snapshot.bundle.metadataRevision,
						projectRevision: snapshot.bundle.project.projectRevision,
						projectSha256: snapshot.bundle.project.sha256,
						body,
						offset,
						length,
					})
					assertCurrent()
					const bytes = validateSoundscaperDesktopBodyChunk(raw, length)
					await writer.write(bytes)
					offset += bytes.byteLength
				}
				await writer.close()
			} catch (error) {
				try { await writer.abort(error) } catch { /* the transfer error owns refusal */ }
				throw error
			} finally {
				writer.releaseLock()
			}
		},
	})
}

function record(value: unknown, name: string): Readonly<Record<string, unknown>> {
	if (!isNonArrayObject(value)) {
		throw new TypeError(`${name} metadata is invalid.`)
	}
	return value as Readonly<Record<string, unknown>>
}

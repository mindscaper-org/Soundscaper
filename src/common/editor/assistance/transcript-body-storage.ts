/* SPDX-License-Identifier: AGPL-3.0-only */

import type { MediaAssetWriter, OwnedMediaAssetPublication } from '../storage/media-asset-write-contract.ts';
import type { AssistanceTranscriptAssetReferenceV1 } from './assistance-asset-reference-v1.ts';

const BODY_KIND = 'assistance-transcript';
const BODY_ENCODING = 'canonical-json-v1';
const MAXIMUM_WRITER_CHUNK_BYTES = 4 * 1024 * 1024;

export interface TranscriptBodyBytes {
	readonly reference: AssistanceTranscriptAssetReferenceV1;
	readonly bytes: Uint8Array<ArrayBuffer>;
}

type Awaitable<Value> = PromiseLike<Value> | Value;

export interface TranscriptBodyStore {
	getMediaAssetMetadata(key: string): Awaitable<unknown>;
	loadMediaAsset(key: string): Awaitable<unknown>;
	beginMediaAssetWrite(key: string, metadata: Readonly<Record<string, unknown>>,
		options: Readonly<{ expectedBytes: number; expectedSha256: string }>): Awaitable<MediaAssetWriter>;
}

export async function publishTranscriptBody(
	store: TranscriptBodyStore,
	publication: TranscriptBodyBytes,
): Promise<OwnedMediaAssetPublication | null> {
	const { body } = publication.reference;
	const existing = await store.getMediaAssetMetadata(body.storageKey);
	if (existing !== null && existing !== undefined) {
		await verifyStoredBody(store, publication, existing);
		return null;
	}
	let writer: MediaAssetWriter;
	try {
		writer = await store.beginMediaAssetWrite(body.storageKey, {
			name: `Transcript ${publication.reference.id}`,
			kind: BODY_KIND,
			encoding: BODY_ENCODING,
			mimeType: body.mimeType,
		}, { expectedBytes: body.byteLength, expectedSha256: body.sha256 });
	} catch (error) {
		const raced = await store.getMediaAssetMetadata(body.storageKey);
		if (raced === null || raced === undefined) throw error;
		await verifyStoredBody(store, publication, raced);
		return null;
	}
	if (!writer || typeof writer.write !== 'function' || typeof writer.abort !== 'function'
		|| typeof writer.commitOwned !== 'function'
		|| !Number.isSafeInteger(writer.maximumChunkBytes) || writer.maximumChunkBytes < 1
		|| writer.maximumChunkBytes > MAXIMUM_WRITER_CHUNK_BYTES) {
		await writer?.abort?.().catch(() => undefined);
		throw new TypeError('Transcript publication requires a bounded owned media writer.');
	}
	let owned: OwnedMediaAssetPublication | null = null;
	try {
		for (let offset = 0; offset < publication.bytes.byteLength; offset += writer.maximumChunkBytes) {
			await writer.write(publication.bytes.subarray(offset, offset + writer.maximumChunkBytes));
		}
		owned = await writer.commitOwned();
		if (!owned || typeof owned.discardIfCurrent !== 'function') {
			throw new TypeError('Transcript publication did not return owned rollback authority.');
		}
		assertStoredMetadata(owned.metadata, publication);
		return owned;
	} catch (error) {
		try {
			if (owned) await owned.discardIfCurrent();
			else await writer.abort();
		} catch (cleanupError) {
			throw new AggregateError([error, cleanupError], 'Transcript publication and cleanup both failed.', { cause: cleanupError });
		}
		throw error;
	}
}

async function verifyStoredBody(
	store: TranscriptBodyStore,
	publication: TranscriptBodyBytes,
	metadata: unknown,
): Promise<void> {
	assertStoredMetadata(metadata, publication);
	const loaded = await store.loadMediaAsset(publication.reference.body.storageKey);
	const bytes = await storedBytes(loaded);
	if (bytes.byteLength !== publication.bytes.byteLength
		|| bytes.some((byte, index) => byte !== publication.bytes[index])) {
		throw new Error('The stored assistance transcript body conflicts with its content address.');
	}
}

function assertStoredMetadata(
	value: unknown,
	publication: TranscriptBodyBytes,
): void {
	const metadata = dataRecord(value);
	const body = publication.reference.body;
	if (!metadata || metadata.sourceId !== body.storageKey
		|| metadata.size !== body.byteLength || metadata.sha256 !== body.sha256
		|| metadata.mimeType !== body.mimeType || metadata.kind !== BODY_KIND
		|| metadata.encoding !== BODY_ENCODING) {
		throw new Error('The stored assistance transcript metadata conflicts with its reference.');
	}
}

async function storedBytes(value: unknown): Promise<Uint8Array> {
	if (value instanceof Blob) return new Uint8Array(await value.arrayBuffer());
	if (value instanceof Uint8Array && !(value.buffer instanceof SharedArrayBuffer)) {
		return Uint8Array.from(value);
	}
	throw new TypeError('Assistance transcript storage returned no immutable body.');
}


function dataRecord(value: unknown): Readonly<Record<string, unknown>> | null {
	if (!value || typeof value !== 'object' || Array.isArray(value) || ArrayBuffer.isView(value)) return null;
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null
		? value as Readonly<Record<string, unknown>> : null;
}

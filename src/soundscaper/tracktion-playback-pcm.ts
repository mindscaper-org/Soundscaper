/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AudioSourceLeaf } from '../common/editor/project-media-types.ts';
import { SOUNDSCAPER_PROJECT_SCHEMA_FAMILY } from '../common/editor/project-schema-identity.ts';
import { parseScapeProjectDocument, serializeScapeProjectDocument } from '../common/editor/scape-project-document.ts';
import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import { createWavHeader, createWavStreamEncoder, inspectWavLayout } from '../common/editor/wav.js';
import { createScapeArchiveByteSource, readScapeArchiveByteRange, type ScapeArchiveByteSource } from '../common/scape/archive-byte-source.ts';
import { SCAPE_ARCHIVE_LIMITS } from '../common/scape/archive-limits.ts';
import { validateSoundscaperProject, type SoundscaperProject } from './editor-project-validation.ts';
import type { TracktionEditProjection } from './tracktion-edit-projection.ts';
import { buildLegacyTracktionEdit } from './tracktion-legacy-edit.ts';
import { maximumTracktionEditBytes } from './tracktion-legacy-edit-xml.ts';

export const TRACKTION_PLAYBACK_PCM_HEADER_BYTES = 8;
const MAGIC = 0x4d435054; // TPCM

export function tracktionPlaybackWavFormat(source: AudioSourceLeaf) {
	return { sampleRate: source.sampleRate, channelCount: source.channelCount, totalFrames: source.frameCount, float: true };
}

export function tracktionPlaybackDocumentLength(prefix: Uint8Array): number {
	if (prefix.byteLength !== TRACKTION_PLAYBACK_PCM_HEADER_BYTES) throw new TypeError('The Tracktion PCM header is incomplete.');
	const view = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength);
	const length = view.getUint32(4, true);
	if (view.getUint32(0, true) !== MAGIC || length < 1 || length > SCAPE_ARCHIVE_LIMITS.maximumProjectBytes) {
		throw new TypeError('The Tracktion PCM header is invalid.');
	}
	return length;
}

/** Send a detached playback document followed by one canonical Float32 WAVE per source. */
export async function writeTracktionPlaybackPcm(project: SoundscaperProject, store: Pick<AudioEditorProjectStore, 'readSourceChunks'> | null,
	open: (byteLength: number) => Promise<(bytes: Uint8Array) => Promise<void>>, signal?: AbortSignal,
	omitMedia: (sourceId: string) => boolean = buildLegacyTracktionEdit(project, { timelineOnly: true, desktopHosted: true }).omitMedia): Promise<void> {
	signal?.throwIfAborted();
	const sourceDocument = serializeScapeProjectDocument(project, { currentProjectSchemaFamily: SOUNDSCAPER_PROJECT_SCHEMA_FAMILY });
	const document = new TextEncoder().encode(sourceDocument);
	if (document.length > SCAPE_ARCHIVE_LIMITS.maximumProjectBytes) throw new RangeError('The Tracktion PCM document is too large.');
	const prefix = new Uint8Array(TRACKTION_PLAYBACK_PCM_HEADER_BYTES);
	const view = new DataView(prefix.buffer);
	view.setUint32(0, MAGIC, true);
	view.setUint32(4, document.length, true);
	const sources = project.sources.filter(source => !omitMedia(source.id)).map(source => {
		if (source.kind !== 'audio') throw new TypeError('The Tracktion playback source must be audio.');
		const format = tracktionPlaybackWavFormat(source);
		return { source, format, bytes: inspectWavLayout(format).byteLength };
	});
	const readSourceChunks = store?.readSourceChunks.bind(store);
	if (sources.length && !readSourceChunks) throw new Error('The Tracktion Edit requires a PCM source reader.');
	const size = sources.reduce((bytes, item) => bytes + item.bytes, prefix.length + document.length);
	if (!Number.isSafeInteger(size)) throw new RangeError('The Tracktion PCM upload is too large.');
	const append = await open(size);
	await append(prefix);
	await append(document);
	for (const { source, format } of sources) {
		signal?.throwIfAborted();
		const wave = createWavStreamEncoder({ ...format, collect: false, onChunk: append });
		const read = new AbortController();
		const readSignal = signal ? AbortSignal.any([signal, read.signal]) : read.signal;
		const chunks = readSourceChunks!(source.storageKey, { signal: readSignal });
		let written = 0;
		let next = readAhead();
		try {
			await wave.settled();
			for (;;) {
				const chunk = await next;
				if (chunk.done) break;
				signal?.throwIfAborted();
				const { channels } = chunk.value;
				const frames = Math.min(source.chunkFrames, source.frameCount - written);
				if (frames <= 0 || channels.length !== source.channelCount || channels.some((plane: Float32Array) =>
					!(plane instanceof Float32Array) || plane.length !== frames)) {
					throw new Error(`Stored Tracktion PCM for ${source.id} does not match its source geometry.`);
				}
				// Encode the current planes before advancing a source that reuses its buffers.
				wave.write(channels);
				next = readAhead();
				await wave.settled();
				written += frames;
			}
		} catch (error) {
			read.abort(error);
			await chunks.return(undefined).catch(() => undefined);
			throw error;
		}
		if (written !== source.frameCount) throw new Error(`Stored Tracktion PCM for ${source.id} ended early.`);
		wave.finalize();
		await wave.settled();

		function readAhead() {
			const pending = chunks.next();
			void pending.catch(() => undefined);
			return pending;
		}
	}
}

interface PlaybackPcmOutput {
	writeFile(path: string, write: (append: (bytes: Uint8Array) => Promise<void>) => Promise<void>, byteLength: number): Promise<void>;
}

export interface PlaybackPcmVirtualFiles {
	readonly sourceIds: ReadonlySet<string>;
	register(sourceId: string, path: string, byteLength: number, header: Uint8Array, reverseFrameBytes?: number): void;
}

/** Derive file identity, relevance, order and sizes from the typed Edit document. */
export async function stageTracktionPlaybackPcm(upload: Blob | ScapeArchiveByteSource, output: PlaybackPcmOutput,
	signal: AbortSignal, projection: TracktionEditProjection, virtual?: PlaybackPcmVirtualFiles) {
	const input = upload instanceof Blob ? createScapeArchiveByteSource({ size: upload.size, maximumReadBytes: 1024 * 1024,
		async read({ offset, length }) { return new Uint8Array(await upload.slice(offset, offset + length).arrayBuffer()); } }) : upload;
	const prefix = await readScapeArchiveByteRange(input, { offset: 0, length: TRACKTION_PLAYBACK_PCM_HEADER_BYTES, signal });
	const length = tracktionPlaybackDocumentLength(prefix);
	if (prefix.length + length > input.size) throw new RangeError('The Tracktion PCM document length is invalid.');
	const body = await readScapeArchiveByteRange(input, { offset: prefix.length, length, signal });
	const project = parseScapeProjectDocument(new TextDecoder('utf-8', { fatal: true }).decode(body),
		{ currentProjectSchemaFamily: SOUNDSCAPER_PROJECT_SCHEMA_FAMILY });
	if (!validateSoundscaperProject(project)) throw new TypeError('The Tracktion PCM document is invalid.');
	const { edit, media, reversedMedia, omitMedia, hasAiDenoise } = buildLegacyTracktionEdit(project, { ...projection, virtualAudioSources: virtual?.sourceIds });
	const editBytes = new TextEncoder().encode(edit);
	if (editBytes.length > maximumTracktionEditBytes) throw new RangeError('The Tracktion PCM Edit is too large.');
	let position = prefix.length + length;
	const virtualFiles = new Map<string, { path: string; byteLength: number; header: Uint8Array; frameBytes: number }>();
	const assets = [...media.values()].filter(({ source }) => !omitMedia(source.id)).map(({ path, source }) => {
		const format = tracktionPlaybackWavFormat(source);
		const layout = inspectWavLayout(format);
		if (virtual?.sourceIds.has(source.id)) {
			virtualFiles.set(source.id, { path, byteLength: layout.byteLength, header: createWavHeader(format), frameBytes: Float32Array.BYTES_PER_ELEMENT * source.channelCount });
			return null;
		}
		const offset = position;
		position += layout.byteLength;
		return { path, format, offset, layout };
	});
	if (virtual && virtualFiles.size !== virtual.sourceIds.size) throw new RangeError('A Tracktion PCM source is outside this Edit.');
	if (position !== input.size) throw new RangeError('The Tracktion PCM upload length disagrees with its source geometry.');
	for (const asset of assets) {
		if (!asset) continue;
		const { path, format, layout, offset } = asset;
		const header = createWavHeader(format);
		const uploadedHeader = await readScapeArchiveByteRange(input, { offset, length: header.byteLength, signal });
		if (!uploadedHeader.every((byte, index) => byte === header[index])) throw new TypeError('The Tracktion PCM source header is invalid.');
		await output.writeFile(path, async append => {
			await append(header);
			const end = offset + layout.byteLength;
			const step = Math.min(1024 * 1024, input.maximumReadBytes) & ~3;
			if (step < 4) throw new RangeError('The Tracktion PCM source requires Float32 input.');
			for (let next = offset + header.byteLength; next < end; next += step) {
				const bytes = await input.read({ offset: next, length: Math.min(step, end - next), signal });
				const samples = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
				for (let index = 0; index < samples.byteLength; index += 4) {
					if (!Number.isFinite(samples.getFloat32(index, true))) throw new TypeError('The Tracktion PCM source contains a non-finite sample.');
				}
				await append(bytes);
			}
		}, layout.byteLength);
	}
	signal.throwIfAborted();
	for (const [sourceId, { path, byteLength, header, frameBytes }] of virtualFiles) {
		virtual?.register(sourceId, path, byteLength, header);
		const reversedPath = reversedMedia.get(sourceId);
		if (reversedPath) virtual?.register(sourceId, reversedPath, byteLength, header, frameBytes);
	}
	await output.writeFile('project.tracktionedit', append => append(editBytes), editBytes.length);
	return { channelCount: Math.max(2, project.masterChannels), hasAiDenoise };
}

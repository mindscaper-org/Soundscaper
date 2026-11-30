/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AudioSourceLeaf } from '../common/editor/project-media-types.ts';
import { SOUNDSCAPER_PROJECT_SCHEMA_FAMILY } from '../common/editor/project-schema-identity.ts';
import { serializeScapeProjectDocument } from '../common/editor/scape-project-document.ts';
import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import { createWavStreamEncoder, inspectWavLayout } from '../common/editor/wav.js';
import { SCAPE_ARCHIVE_LIMITS } from '../common/scape/archive-limits.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';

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
export async function writeTracktionPlaybackPcm(project: SoundscaperProject, store: Pick<AudioEditorProjectStore, 'readSourceChunks'>,
	open: (byteLength: number) => Promise<(bytes: Uint8Array) => Promise<void>>, signal?: AbortSignal): Promise<void> {
	signal?.throwIfAborted();
	const sourceDocument = serializeScapeProjectDocument(project, { currentProjectSchemaFamily: SOUNDSCAPER_PROJECT_SCHEMA_FAMILY });
	const document = new TextEncoder().encode(sourceDocument);
	if (document.length > SCAPE_ARCHIVE_LIMITS.maximumProjectBytes) throw new RangeError('The Tracktion PCM document is too large.');
	const prefix = new Uint8Array(TRACKTION_PLAYBACK_PCM_HEADER_BYTES);
	const view = new DataView(prefix.buffer);
	view.setUint32(0, MAGIC, true);
	view.setUint32(4, document.length, true);
	const sources = project.sources.map(source => {
		if (source.kind !== 'audio') throw new TypeError('The Tracktion playback source must be audio.');
		const format = tracktionPlaybackWavFormat(source);
		return { source, format, bytes: inspectWavLayout(format).byteLength };
	});
	const size = sources.reduce((bytes, item) => bytes + item.bytes, prefix.length + document.length);
	if (!Number.isSafeInteger(size)) throw new RangeError('The Tracktion PCM upload is too large.');
	const append = await open(size);
	await append(prefix);
	await append(document);
	for (const { source, format } of sources) {
		signal?.throwIfAborted();
		const wave = createWavStreamEncoder({ ...format, collect: false, onChunk: append });
		await wave.settled();
		let written = 0;
		for await (const { channels } of store.readSourceChunks(source.storageKey, { signal })) {
			signal?.throwIfAborted();
			const frames = Math.min(source.chunkFrames, source.frameCount - written);
			if (frames <= 0 || channels.length !== source.channelCount || channels.some((plane: Float32Array) =>
				!(plane instanceof Float32Array) || plane.length !== frames)) {
				throw new Error(`Stored Tracktion PCM for ${source.id} does not match its source geometry.`);
			}
			wave.write(channels);
			await wave.settled();
			written += frames;
		}
		if (written !== source.frameCount) throw new Error(`Stored Tracktion PCM for ${source.id} ended early.`);
		wave.finalize();
		await wave.settled();
	}
}

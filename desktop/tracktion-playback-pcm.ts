/* SPDX-License-Identifier: AGPL-3.0-only */

import { SOUNDSCAPER_PROJECT_SCHEMA_FAMILY } from '../src/common/editor/project-schema-identity.ts';
import { parseScapeProjectDocument } from '../src/common/editor/scape-project-document.ts';
import { createWavHeader, inspectWavLayout } from '../src/common/editor/wav.js';
import { readScapeArchiveByteRange, type ScapeArchiveByteSource } from '../src/common/scape/archive-byte-source.ts';
import { validateSoundscaperProject } from '../src/soundscaper/editor-project-validation.ts';
import type { TracktionEditProjection } from '../src/soundscaper/tracktion-edit-projection.ts';
import { buildLegacyTracktionEdit } from '../src/soundscaper/tracktion-legacy-edit.ts';
import { maximumTracktionEditBytes } from '../src/soundscaper/tracktion-legacy-edit-xml.ts';
import { TRACKTION_PLAYBACK_PCM_HEADER_BYTES, tracktionPlaybackDocumentLength, tracktionPlaybackWavFormat }
	from '../src/soundscaper/tracktion-playback-pcm.ts';

interface PlaybackPcmOutput {
	writeFile(path: string, write: (append: (bytes: Uint8Array) => Promise<void>) => Promise<void>, byteLength: number): Promise<void>;
}

/** The document owns the file list and all media geometry. The wire contains no paths. */
export async function stageTracktionPlaybackPcm(input: ScapeArchiveByteSource, output: PlaybackPcmOutput,
	signal: AbortSignal, projection: TracktionEditProjection) {
	const prefix = await readScapeArchiveByteRange(input, { offset: 0, length: TRACKTION_PLAYBACK_PCM_HEADER_BYTES, signal });
	const length = tracktionPlaybackDocumentLength(prefix);
	if (prefix.length + length > input.size) throw new RangeError('The Tracktion PCM document length is invalid.');
	const body = new Uint8Array(length);
	for (let offset = 0; offset < length;) {
		const part = await input.read({ offset: offset + prefix.length, length: Math.min(length - offset, input.maximumReadBytes), signal });
		body.set(part, offset);
		offset += part.length;
	}
	const project = parseScapeProjectDocument(new TextDecoder('utf-8', { fatal: true }).decode(body),
		{ currentProjectSchemaFamily: SOUNDSCAPER_PROJECT_SCHEMA_FAMILY });
	if (!validateSoundscaperProject(project)) throw new TypeError('The Tracktion PCM document is invalid.');
	const { edit, media, omitMedia, hasAiDenoise } = buildLegacyTracktionEdit(project, projection);
	const editBytes = Buffer.from(edit);
	if (editBytes.length > maximumTracktionEditBytes) throw new RangeError('The Tracktion PCM Edit is too large.');
	let position = prefix.length + length;
	const assets = [...media.values()].map(({ path, source }) => {
		const format = tracktionPlaybackWavFormat(source);
		const offset = position;
		const layout = inspectWavLayout(format);
		position += layout.byteLength;
		return { path, format, offset, layout, skip: omitMedia(source.id) };
	});
	if (position !== input.size) throw new RangeError('The Tracktion PCM upload length disagrees with its source geometry.');
	for (const { path, format, layout, offset, skip } of assets) {
		const header = createWavHeader(format);
		const uploadedHeader = await readScapeArchiveByteRange(input, { offset, length: header.byteLength, signal });
		if (!Buffer.from(uploadedHeader).equals(header)) throw new TypeError('The Tracktion PCM source header is invalid.');
		if (skip) continue;
		await output.writeFile(path, async append => {
			await append(header);
			const end = offset + layout.byteLength;
			const step = Math.min(1024 * 1024, input.maximumReadBytes) & ~3;
			if (step < 4) throw new RangeError('The Tracktion PCM source requires Float32 input.');
			for (let next = offset + header.byteLength; next < end; next += step) {
				const bytes = await input.read({ offset: next, length: Math.min(step, end - next), signal });
				const samples = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
				if (!samples.every(Number.isFinite)) throw new TypeError('The Tracktion PCM source contains a non-finite sample.');
				await append(bytes);
			}
		}, layout.byteLength);
	}
	signal.throwIfAborted();
	await output.writeFile('project.tracktionedit', append => append(editBytes), editBytes.length);
	return { channelCount: Math.max(2, project.masterChannels), hasAiDenoise };
}

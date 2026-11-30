/* SPDX-License-Identifier: AGPL-3.0-only */

import { FileSizeWarningRequiredError } from '../common/editor/controller/shared/file-size-warning.ts';
import { openThreadedMidiRenderer } from '../common/editor/engine/midi-threaded-renderer.ts';
import { SCAPE_MIME_TYPE } from '../common/editor/scape-project-format.ts';
import { exportScapeProject } from '../common/editor/scape-project.js';
import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import { isGeneratedMidiSource } from '../common/editor/storage/midi-source.ts';
import { inspectWavLayout } from '../common/editor/wav.js';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { openTracktionPcmSource, type TracktionMediaSources } from './tracktion-media-read.ts';
import {
	TRACKTION_PLAYBACK_PCM_MIME, tracktionWebPlaybackArchiveBytes, tracktionWebPlaybackMediaBytes, TracktionWebPlaybackCapacityError,
} from './tracktion-web-playback-capacity.ts';

const smallArchiveBytes = 65 * 1024 * 1024;

export async function withWebTracktionPlaybackPcm<Result>(project: SoundscaperProject, store: AudioEditorProjectStore,
	omitMedia: (sourceId: string) => boolean, signal: AbortSignal,
	consume: (archive: Blob, media: TracktionMediaSources) => Promise<Result>): Promise<Result | null> {
	const { writeTracktionPlaybackPcm, tracktionPlaybackWavFormat } = await import('./tracktion-playback-pcm.ts');
	const media = new Map<string, ReturnType<typeof openTracktionPcmSource>>();
	let sink: Awaited<ReturnType<typeof openPlaybackSink>> | undefined;
	const parts: BlobPart[] = [];
	let sealed = false;
	let attached = false;
	try {
		const sources = project.sources.filter(source => source.kind === 'audio').filter(source => !omitMedia(source.id));
		const bytes = sources.reduce((total, source) => total + inspectWavLayout(tracktionPlaybackWavFormat(source)).byteLength, 0);
		if (bytes > tracktionWebPlaybackMediaBytes) {
			for (const source of sources) {
				signal.throwIfAborted();
				const record = await store.getSourceMetadata(source.storageKey);
				if (!isGeneratedMidiSource(record)) continue;
				const { data, instrument, sampleRate } = record.midiRecipe;
				if (instrument !== 'fluidsynth' && instrument !== 'libadlmidi') continue;
				if (sampleRate !== source.sampleRate || record.frameCount !== source.frameCount || record.channelCount !== source.channelCount) {
					throw new Error('The Tracktion MIDI source geometry changed.');
				}
				media.set(source.id, openTracktionPcmSource(source, start => openThreadedMidiRenderer(data, instrument,
					sampleRate, undefined, start, source.channelCount)));
			}
		}
		await writeTracktionPlaybackPcm(project, store, async size => {
			if (size > tracktionWebPlaybackArchiveBytes) throw new TracktionWebPlaybackCapacityError();
			if (size <= smallArchiveBytes) return async bytes => { parts.push(Uint8Array.from(bytes)); };
			sink = await openPlaybackSink();
			return sink.write;
		}, signal, sourceId => omitMedia(sourceId) || media.has(sourceId));
		const archive = sink ? await sink.close(TRACKTION_PLAYBACK_PCM_MIME) : new Blob(parts, { type: TRACKTION_PLAYBACK_PCM_MIME });
		sealed = true;
		signal.throwIfAborted();
		const result = await consume(archive, media);
		attached = true;
		return result;
	} catch (error) {
		if (error instanceof TracktionWebPlaybackCapacityError
			|| (error instanceof DOMException && error.name === 'QuotaExceededError')) return null;
		throw error;
	} finally {
		if (!attached) await Promise.allSettled([...media.values()].map(source => source.close()));
		if (sealed) await sink?.remove();
		else await sink?.abort();
	}
}

export async function withWebTracktionArchive<Result>(project: SoundscaperProject, store: AudioEditorProjectStore,
	signal: AbortSignal | undefined, consume: (archive: Blob) => Promise<Result>): Promise<Result | null> {
	try {
		const { blob } = await exportScapeProject(project, store, { signal, maximumBlobBytes: smallArchiveBytes });
		signal?.throwIfAborted();
		if (!blob) throw new Error('Soundscaper could not stage the project for Tracktion.');
		return await consume(blob);
	} catch (error) {
		if (error instanceof TracktionWebPlaybackCapacityError) return null;
		if (!(error instanceof FileSizeWarningRequiredError)) throw error;
		if (error.warning.thresholdBytes !== smallArchiveBytes || error.warning.byteLength > tracktionWebPlaybackArchiveBytes) return null;
	}
	// A leased scratch file can be read by the worker as a Blob without transferring a project-sized buffer.
	const sink = await openPlaybackSink();
	let sealed = false;
	try {
		await exportScapeProject(project, store, { signal, createWritable(maximum: number) {
			if (maximum > tracktionWebPlaybackArchiveBytes) throw new TracktionWebPlaybackCapacityError();
			return new WritableStream<Uint8Array>({ write: (chunk) => sink.write(chunk) });
		} });
		const archive = await sink.close(SCAPE_MIME_TYPE);
		sealed = true;
		signal?.throwIfAborted();
		return await consume(archive);
	} catch (error) {
		if (error instanceof TracktionWebPlaybackCapacityError
			|| (error instanceof DOMException && error.name === 'QuotaExceededError')) return null;
		throw error;
	} finally {
		if (sealed) await sink.remove();
		else await sink.abort();
	}
}

async function openPlaybackSink() {
	const { createTemporaryFileSink } = await import('../common/editor/storage/temporary-export-sink.ts');
	return await createTemporaryFileSink('tracktion-playback', {
		temporaryExportClosed: 'The temporary export sink is closed.',
		largeStemsStorageRequired: 'Large exports require file storage.',
		stemArchiveClosed: 'The archive is closed.',
	});
}

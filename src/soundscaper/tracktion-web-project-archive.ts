/* SPDX-License-Identifier: AGPL-3.0-only */

import { openThreadedMidiRenderer } from '../common/editor/engine/midi-threaded-renderer.ts';
import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import { isGeneratedMidiSource } from '../common/editor/storage/midi-source.ts';
import { inspectWavLayout } from '../common/editor/wav.js';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { tracktionGeneratedMidiSources } from './tracktion-generated-midi-source.ts';
import { openTracktionMidiPcmSource } from './tracktion-media-read.ts';
import { writeTracktionPlaybackPcm, tracktionPlaybackWavFormat } from './tracktion-playback-pcm.ts';
import { openTracktionStoredPcmSource } from './tracktion-stored-media-source.ts';
import { openTracktionTemporaryPcm } from './tracktion-temporary-pcm.ts';
import type { TracktionMediaSources, TracktionPcmSource } from './tracktion-wav-source.ts';
import {
	TRACKTION_PLAYBACK_PCM_MIME, tracktionWebPlaybackArchiveBytes, tracktionWebPlaybackMediaBytes, TracktionWebPlaybackCapacityError,
} from './tracktion-web-playback-capacity.ts';

const smallArchiveBytes = 65 * 1024 * 1024;

export async function withWebTracktionPcmEdit<Result>(project: SoundscaperProject, store: AudioEditorProjectStore,
	omitMedia: (sourceId: string) => boolean, sourceMode: 'live' | 'canonical', signal: AbortSignal,
	consume: (archive: Blob, media: TracktionMediaSources) => Promise<Result>): Promise<Result | null> {
	const media = new Map<string, TracktionPcmSource>();
	let sink: Awaited<ReturnType<typeof openTracktionTemporaryPcm>> | undefined;
	const parts: BlobPart[] = [];
	let sealed = false;
	let attached = false;
	try {
		const sources = project.sources.filter(source => source.kind === 'audio').filter(source => !omitMedia(source.id))
			.map(source => ({ source, bytes: inspectWavLayout(tracktionPlaybackWavFormat(source)).byteLength }));
		let residentBytes = sources.reduce((total, { bytes }) => total + bytes, 0);
		let memoryMidiBytes = 0;
		for await (const { source, dry } of tracktionGeneratedMidiSources(project, store, omitMedia, signal)) {
			const { openWebTracktionGeneratedMidi } = await import('./tracktion-web-generated-midi.ts');
			const bytes = inspectWavLayout(tracktionPlaybackWavFormat(source)).byteLength;
			const fileBacked = memoryMidiBytes + bytes > tracktionWebPlaybackMediaBytes;
			const wave = await openWebTracktionGeneratedMidi(source, dry, store, signal, fileBacked);
			media.set(source.id, wave);
			residentBytes -= bytes;
			if (!fileBacked) memoryMidiBytes += bytes;
		}
		if (residentBytes > tracktionWebPlaybackMediaBytes) {
			const stored = [];
			for (const { source, bytes } of sources) {
				if (media.has(source.id)) continue;
				signal.throwIfAborted();
				const record = await store.getSourceMetadata(source.storageKey);
				if (!record) continue;
				const recipe = isGeneratedMidiSource(record) ? record.midiRecipe : undefined;
				if (recipe?.instrument === 'fluidsynth' || recipe?.instrument === 'libadlmidi') {
					const { data, instrument, sampleRate } = recipe;
					if (sampleRate !== source.sampleRate || record.frameCount !== source.frameCount || record.channelCount !== source.channelCount) {
						throw new Error('The Tracktion MIDI source geometry changed.');
					}
					media.set(source.id, openTracktionMidiPcmSource(source, start => openThreadedMidiRenderer(data, instrument,
						sampleRate, undefined, start, source.channelCount), { sourceMode, prepareFirstBlock: media.size === 0 }));
					residentBytes -= bytes;
				} else stored.push({ source, bytes, record });
			}
			for (const { source, bytes, record } of stored.sort((a, b) => b.bytes - a.bytes)) {
				if (residentBytes <= tracktionWebPlaybackMediaBytes) break;
				media.set(source.id, openTracktionStoredPcmSource(source, store, record));
				residentBytes -= bytes;
			}
		}
		await writeTracktionPlaybackPcm(project, store, async size => {
			if (size > tracktionWebPlaybackArchiveBytes) throw new TracktionWebPlaybackCapacityError();
			if (size <= smallArchiveBytes) return async bytes => { parts.push(Uint8Array.from(bytes)); };
			sink = await openTracktionTemporaryPcm('tracktion-playback');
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

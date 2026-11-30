/* SPDX-License-Identifier: AGPL-3.0-only */

import { AUDIO_EDITOR_PCM_CHUNK_FRAMES } from '../common/editor/pcm-chunks.js';
import type { AudioSourceLeaf } from '../common/editor/project-media-types.ts';
import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import { createWavStreamEncoder } from '../common/editor/wav.js';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { tracktionMidiSourceRange } from './tracktion-generated-midi-source.ts';
import { openTracktionPcmStream } from './tracktion-pcm-stream.ts';
import { tracktionPlaybackWavFormat, writeTracktionPlaybackPcm } from './tracktion-playback-pcm.ts';
import { openTracktionStoredPcmSource } from './tracktion-stored-media-source.ts';
import { openTracktionTemporaryPcm } from './tracktion-temporary-pcm.ts';
import type { TracktionPcmSource } from './tracktion-wav-source.ts';
import { TRACKTION_PLAYBACK_PCM_MIME } from './tracktion-web-playback-capacity.ts';
import { streamOnTracktionWebHost } from './tracktion-web-render-host.ts';

export async function openWebTracktionMidiStream(source: AudioSourceLeaf, dry: SoundscaperProject, signal: AbortSignal) {
	const document: BlobPart[] = [];
	await writeTracktionPlaybackPcm(dry, null, async () => async bytes => { document.push(Uint8Array.from(bytes)); }, signal, () => true);
	const archive = new Blob(document, { type: TRACKTION_PLAYBACK_PCM_MIME });
	return openTracktionPcmStream({ sampleRate: source.sampleRate, channelCount: source.channelCount, frameCount: source.frameCount, discard: 0 },
		signal, (endpoint, renderSignal) => streamOnTracktionWebHost(archive, tracktionMidiSourceRange(source), {}, new Map(), renderSignal, endpoint));
}

/** Render continuously at the source rate so reverse and warp can seek without restarting voices. */
export async function openWebTracktionGeneratedMidi(source: AudioSourceLeaf, dry: SoundscaperProject,
	store: AudioEditorProjectStore, signal: AbortSignal, fileBacked: boolean): Promise<TracktionPcmSource> {
	const sink = fileBacked ? await openTracktionTemporaryPcm('tracktion-midi.wav') : undefined;
	if (sink && !sink.persistent) {
		await sink.abort();
		return await storeWebTracktionMidi(source, dry, store, signal);
	}
	try {
		const blocks: BlobPart[] = [];
		const format = tracktionPlaybackWavFormat(source);
		const encoder = createWavStreamEncoder({ ...format, collect: false,
			onChunk: sink?.write ?? (bytes => { blocks.push(Uint8Array.from(bytes)); }) });
		const stream = await openWebTracktionMidiStream(source, dry, signal);
		try {
			await encoder.settled();
			for await (const channels of stream.chunks) {
				encoder.write(channels);
				await encoder.settled();
			}
			encoder.finalize();
			await encoder.settled();
		} finally { await stream.dispose(); }
		const file = sink ? await sink.close('audio/wav') : new Blob(blocks, { type: 'audio/wav' });
		return {
			byteLength: file.size,
			async read(offset, destination, readSignal) {
				readSignal?.throwIfAborted();
				const bytes = new Uint8Array(await file.slice(offset, offset + destination.byteLength).arrayBuffer());
				readSignal?.throwIfAborted();
				if (bytes.byteLength !== destination.byteLength) throw new RangeError('The Tracktion MIDI PCM range is outside the source.');
				destination.set(bytes);
			},
			async close() { await sink?.remove(); },
		};
	} catch (error) {
		await sink?.abort();
		throw error;
	}
}

/** Use the existing PCM repository when the browser cannot open a temporary file. */
async function storeWebTracktionMidi(source: AudioSourceLeaf, dry: SoundscaperProject,
	store: AudioEditorProjectStore, signal: AbortSignal): Promise<TracktionPcmSource> {
	const storageKey = `tracktion-midi-${crypto.randomUUID()}`;
	const chunkFrames = AUDIO_EDITOR_PCM_CHUNK_FRAMES;
	const writer = await store.beginSourceWrite(storageKey, { sampleRate: source.sampleRate, channelCount: source.channelCount,
		chunkFrames, requirePersistentPcm: true });
	let record: Awaited<ReturnType<typeof writer.commit>> | undefined;
	try {
		const stream = await openWebTracktionMidiStream(source, dry, signal);
		try {
			const chunk = Array.from({ length: source.channelCount }, () => new Float32Array(chunkFrames));
			let frames = 0;
			for await (const packet of stream.chunks) {
				for (const [channel, plane] of packet.entries()) chunk[channel]!.set(plane, frames);
				frames += packet[0]!.length;
				if (frames === chunkFrames) {
					await writer.write(chunk, { signal });
					frames = 0;
				}
			}
			if (frames) await writer.write(chunk.map(plane => plane.subarray(0, frames)), { signal });
		} finally { await stream.dispose(); }
		record = await writer.commit({}, { signal });
		const pcm = openTracktionStoredPcmSource({ ...source, storageKey, chunkFrames }, store, record);
		const generation = record;
		let closing: Promise<void> | undefined;
		return { ...pcm, close: () => closing ??= pcm.close().finally(async () => { await store.discardSourceIfCurrent(generation); }) };
	} catch (error) {
		if (record) await store.discardSourceIfCurrent(record);
		else await writer.abort();
		throw error;
	}
}

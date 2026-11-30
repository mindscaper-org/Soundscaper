/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AudioSourceLeaf } from '../common/editor/project-media-types.ts';
import { createWavStreamEncoder } from '../common/editor/wav.js';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { tracktionMidiSourceRange } from './tracktion-generated-midi-source.ts';
import { openTracktionPcmStream } from './tracktion-pcm-stream.ts';
import { tracktionPlaybackWavFormat, writeTracktionPlaybackPcm } from './tracktion-playback-pcm.ts';
import { openTracktionTemporaryPcm } from './tracktion-temporary-pcm.ts';
import type { TracktionPcmSource } from './tracktion-wav-source.ts';
import { TRACKTION_PLAYBACK_PCM_MIME, TracktionWebPlaybackCapacityError } from './tracktion-web-playback-capacity.ts';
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
	signal: AbortSignal, fileBacked: boolean): Promise<TracktionPcmSource> {
	const sink = fileBacked ? await openTracktionTemporaryPcm('tracktion-midi.wav') : undefined;
	try {
		if (sink && !sink.persistent) throw new TracktionWebPlaybackCapacityError();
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

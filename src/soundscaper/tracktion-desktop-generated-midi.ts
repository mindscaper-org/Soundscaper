/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AudioSourceLeaf } from '../common/editor/project-media-types.ts';
import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { serializeTracktionOperations } from './tracktion-desktop-project-archive.ts';
import { desktopRenderBridge, renderDesktopArchive, renderDesktopFile } from './tracktion-desktop-render-host.ts';
import { tracktionGeneratedMidiSources, tracktionMidiSourceRange } from './tracktion-generated-midi-source.ts';
import { openTracktionMidiWaveChunks } from './tracktion-midi-source-chunks.ts';
import { tracktionRenderPcmBytes, tracktionRenderReadBytes, tracktionSnapshotPcmBytes } from './tracktion-snapshot-render-contract.ts';
import { openTracktionTemporaryPcm } from './tracktion-temporary-pcm.ts';

const serializeMidiSpool = serializeTracktionOperations();

/** Render before the receiving archive enters the desktop render queue. */
export async function withDesktopTracktionMidiSources<Result>(project: SoundscaperProject, store: AudioEditorProjectStore,
	omitMedia: (sourceId: string) => boolean, signal: AbortSignal | undefined,
	consume: (mediaStore: AudioEditorProjectStore, generated: boolean) => Promise<Result>): Promise<Result> {
	const readers = new Map<string, Awaited<ReturnType<typeof openTracktionMidiWaveChunks>>>();
	const release: (() => Promise<void>)[] = [];
	const renderSignal = signal ?? new AbortController().signal;
	let remainingMemory = tracktionSnapshotPcmBytes;
	try {
		for await (const { source, dry } of tracktionGeneratedMidiSources(project, store, omitMedia, renderSignal)) {
			if (readers.has(source.storageKey)) continue;
			const bytes = tracktionRenderPcmBytes(0, source.frameCount) + 4096;
			const buffered = bytes <= remainingMemory;
			const output = await openDesktopTracktionMidiWave(source, dry, renderSignal, buffered);
			if (buffered) remainingMemory -= bytes;
			release.push(output.dispose);
			readers.set(source.storageKey, await openTracktionMidiWaveChunks(source, output.file, renderSignal));
		}
		if (readers.size === 0) return await consume(store, false);
		return await consume(new Proxy(store, {
			get(target, property) {
				if (property === 'readSourceChunks') return readSourceChunks;
				const value = Reflect.get(target, property);
				return typeof value === 'function' ? value.bind(target) : value;
			},
		}), true);
	} finally { await Promise.allSettled(release.map(dispose => dispose())); }

	async function* readSourceChunks(key: string, options: Readonly<{ signal?: AbortSignal }> = {}) {
		const read = readers.get(key);
		yield* read ? read(options.signal) : store.readSourceChunks(key, options);
	}
}

export async function openDesktopTracktionMidiWave(source: AudioSourceLeaf, dry: SoundscaperProject,
	signal: AbortSignal, buffered: boolean) {
	const desktop = desktopRenderBridge();
	if (!desktop) throw new Error('The desktop Tracktion render host is unavailable.');
	const range = tracktionMidiSourceRange(source);
	const omitMedia = () => true;
	if (buffered) {
		const output = await renderDesktopArchive(desktop, dry, null, range, signal, { omitMedia });
		if (!(output instanceof ArrayBuffer)) {
			await desktop.releaseRenderFile(output.id);
			throw new Error('Tracktion did not return buffered MIDI PCM.');
		}
		return { file: new Blob([output]), dispose: async () => undefined };
	}
	return await serializeMidiSpool(async () => {
		const sink = await openTracktionTemporaryPcm('tracktion-midi.wav');
		try {
			if (!sink.persistent) throw new Error('Tracktion requires file storage for this MIDI source.');
			const output = await renderDesktopFile(desktop, dry, null, range, signal, { omitMedia, midiSource: true });
			try {
				for (let offset = 0; offset < output.file.size; offset += tracktionRenderReadBytes) {
					signal.throwIfAborted();
					const bytes = await output.file.slice(offset, Math.min(output.file.size, offset + tracktionRenderReadBytes)).arrayBuffer();
					await sink.write(bytes);
				}
			} finally { await output.dispose(); }
			return { file: await sink.close('audio/wav'), dispose: sink.remove };
		} catch (error) {
			await sink.abort();
			throw error;
		}
	});
}

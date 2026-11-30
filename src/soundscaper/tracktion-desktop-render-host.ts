/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import type { WavBlobPcmSource } from '../common/editor/wav-pcm-chunk-reader.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { serializeTracktionOperations, uploadDesktopTracktionArchive, type TracktionDesktopArchiveUpload } from './tracktion-desktop-project-archive.ts';
import type { TracktionRenderFile, TracktionSnapshotRenderRange } from './tracktion-snapshot-render-contract.ts';

const serializeDesktopRenders = serializeTracktionOperations();

type RenderUpload = TracktionDesktopArchiveUpload<ArrayBuffer | TracktionRenderFile>;
type DesktopRenderOptions = Readonly<{
	omitMedia?: (sourceId: string) => boolean;
	usePcm?: boolean;
	stream?: boolean;
	midiSource?: true;
	spectrogram?: true;
}>;
export interface TracktionDesktopRenderBridge {
	beginRenderArchive(request: TracktionSnapshotRenderRange & Readonly<{ maximumBytes: number; channelCount: number; stream?: boolean; pcm?: true; midiSource?: true; spectrogram?: true }>): ReturnType<RenderUpload['begin']>;
	writeRenderArchive: RenderUpload['write'];
	finishRenderArchive: RenderUpload['finish'];
	abortRenderArchive: RenderUpload['abort'];
	readRenderFile(request: Readonly<{ id: string; offset: number; length: number }>): Promise<ArrayBuffer>;
	releaseRenderFile(id: string): Promise<boolean>;
}

export function desktopRenderBridge(): TracktionDesktopRenderBridge | undefined {
	return (globalThis as typeof globalThis & { soundscaperTracktion?: TracktionDesktopRenderBridge }).soundscaperTracktion;
}

export async function renderDesktopArchive(desktop: TracktionDesktopRenderBridge, project: SoundscaperProject, store: AudioEditorProjectStore | null,
	range: TracktionSnapshotRenderRange, signal?: AbortSignal, { stream = false, omitMedia, usePcm, midiSource, spectrogram }: DesktopRenderOptions = {}): Promise<ArrayBuffer | TracktionRenderFile> {
	const hasSavedEffects = project.nativePluginStates.length > 0;
	const pcm = !hasSavedEffects && omitMedia && (usePcm || project.sources.every(source => omitMedia(source.id))) ? { omitMedia } : undefined;
	return await serializeDesktopRenders(() => uploadDesktopTracktionArchive({
		begin: (maximumBytes) => desktop.beginRenderArchive({ ...range, maximumBytes, stream, channelCount: Math.max(2, project.masterChannels),
			...(pcm && { pcm: true }), ...(midiSource && { midiSource }), ...(spectrogram && { spectrogram }) }),
		write: desktop.writeRenderArchive, finish: desktop.finishRenderArchive,
		abort: desktop.abortRenderArchive,
	}, project, store, signal, hasSavedEffects, pcm));
}

export async function renderDesktopFile(desktop: TracktionDesktopRenderBridge, project: SoundscaperProject, store: AudioEditorProjectStore | null,
	range: TracktionSnapshotRenderRange, signal: AbortSignal, options: Omit<DesktopRenderOptions, 'stream'>) {
	const output = await renderDesktopArchive(desktop, project, store, range, signal, { ...options, stream: true });
	if (output instanceof ArrayBuffer) throw new Error('Tracktion did not return a render file.');
	const file: WavBlobPcmSource = { size: output.size, slice(start, end) {
		return { arrayBuffer: async () => {
			signal.throwIfAborted();
			return await desktop.readRenderFile({ id: output.id, offset: start, length: end - start });
		} };
	} };
	return { file, dispose: async () => { await desktop.releaseRenderFile(output.id); } };
}

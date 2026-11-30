/* SPDX-License-Identifier: AGPL-3.0-only */

import type { OpenProductAudioMixStream } from '../common/editor/controller/export/export-snapshot-renderer.ts';
import { MAXIMUM_OFFLINE_RENDER_OUTPUT_USEFUL_BINARY_BYTES } from '../common/editor/engine/offline-render-admission.ts';
import type { EngineCutPreviewRenderer } from '../common/editor/engine/cut-preview.ts';
import type { EnginePreparedSpeedRenderer } from '../common/editor/engine/prepared-speed-render.ts';
import type { ProductAudioMixRenderer } from '../common/editor/engine/product-audio-mix-renderer.ts';
import type { EngineRenderMixOptions } from '../common/editor/engine/public-api.ts';
import { resolveRenderPreRollFrames } from '../common/editor/engine/rendering-range.ts';
import type { EngineProject } from '../common/editor/engine/types.ts';
import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import { inspectWavBlobPcm } from '../common/editor/wav-import.js';
import { createWavBlobPcmChunkReader, type WavBlobPcmSource } from '../common/editor/wav-pcm-chunk-reader.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { serializeTracktionOperations, uploadDesktopTracktionArchive, type TracktionDesktopArchiveUpload } from './tracktion-desktop-project-archive.ts';
import { projectTracktionDryClip } from './tracktion-dry-clip-project.ts';
import type { TracktionEditProjection } from './tracktion-edit-projection.ts';
import { readTracktionEditorEdit } from './tracktion-editor-edit.ts';
import { projectTracktionAudition, projectTracktionMix } from './tracktion-mix-project.ts';
import { openTracktionPcmStream } from './tracktion-pcm-stream.ts';
import { projectForTracktionSavedEffectArchive } from './tracktion-saved-plugin-projection.ts';
import {
	isTracktionCutPreviewTrack, isTracktionFileRenderRange, isTracktionPreparedSpeedRender, isTracktionSnapshotRenderRange,
	tracktionRenderFrameCount, tracktionRenderPcmBytes, tracktionSnapshotPcmBytes,
	type TracktionRenderFile, type TracktionSnapshotRenderRange, type TracktionWebRenderDestination,
} from './tracktion-snapshot-render-contract.ts';
import { tracktionStagedSourceStore } from './tracktion-staged-sources.ts';
import { renderFileOnTracktionWebHost, renderOnTracktionWebHost, streamOnTracktionWebHost } from './tracktion-web-render-host.ts';
import { openTracktionRenderScratch, type TracktionRenderScratch } from './tracktion-web-render-scratch.ts';

type RenderUpload = TracktionDesktopArchiveUpload<ArrayBuffer | TracktionRenderFile>;
interface TracktionDesktopRenderBridge {
	beginRenderArchive(request: TracktionSnapshotRenderRange & Readonly<{ maximumBytes: number; channelCount: number; stream?: boolean }>): ReturnType<RenderUpload['begin']>;
	writeRenderArchive: RenderUpload['write'];
	finishRenderArchive: RenderUpload['finish'];
	abortRenderArchive: RenderUpload['abort'];
	readRenderFile(request: Readonly<{ id: string; offset: number; length: number }>): Promise<ArrayBuffer>;
	releaseRenderFile(id: string): Promise<boolean>;
}

type RenderRange = TracktionSnapshotRenderRange & { readonly discard: number };
type RenderEdit = Readonly<{ project: SoundscaperProject; omitMedia(sourceId: string): boolean }>;
type FileRenderOptions = Omit<TracktionWebRenderDestination, 'maximumBytes' | 'handle'> & Readonly<{ signal: AbortSignal }>;
const serializeDesktopRenders = serializeTracktionOperations();

export function createTracktionAudioMixRenderer(store: AudioEditorProjectStore): ProductAudioMixRenderer {
	return async (project, options, signal, stagedSources) => {
		signal?.throwIfAborted();
		if (stagedSources && project && typeof project === 'object' && !('schemaVersion' in project)) {
			const audition = projectTracktionAudition(project as EngineProject);
			const range = mixRange(options);
			return audition && range ? await renderProject(projectTracktionMix(audition, options), range,
				tracktionStagedSourceStore(store, audition, stagedSources), signal ?? undefined) : null;
		}
		const dryClip = projectTracktionDryClip(project, options);
		if (dryClip) {
			const range = mixRange({ ...options, trackId: null, includeTrackPan: true });
			const rendered = range ? await renderProject(dryClip.project, range, store, signal ?? undefined) : null;
			return rendered && { ...rendered, channels: rendered.channels.slice(0, dryClip.channelCount) };
		}
		const range = mixRange(options);
		return range ? await renderProject(projectTracktionMix(project, options), range, store, signal ?? undefined) : null;
	};
}

export function createTracktionAudioMixStream(store: AudioEditorProjectStore): OpenProductAudioMixStream {
	return async ({ project, range: options, preferStreaming, signal, onProgress }) => {
		const desktop = desktopRenderBridge();
		const range = mixRange(options);
		if (!range) return null;
		const edit = projectForTracktionRender(projectTracktionMix(project, options), Boolean(desktop), range);
		if (!edit) return null;
		const { project: snapshotProject } = edit;
		const channelCount = Math.max(2, snapshotProject.masterChannels);
		if (!isTracktionFileRenderRange(range.start, range.end, channelCount)
			|| (!preferStreaming && isTracktionSnapshotRenderRange(range.start, range.end, channelCount))) return null;
		const scratch = desktop ? null : await openTracktionRenderScratch();
		if (!desktop && !scratch) return openWebTracktionProjectPcmStream(edit, store, range, signal);
		const { discard, ...snapshot } = range;
		const output = await renderOnFile(desktop, edit, store, snapshot, scratch, { signal, onProgress });
		if (!output) return null;
		try {
			signal.throwIfAborted();
			const reader = await tracktionPcmReader(output.file, snapshotProject.sampleRate, channelCount, range, signal);
			return { sampleRate: snapshotProject.sampleRate, frameCount: range.end - range.start - discard,
				chunks: tracktionPcmChunks(reader, discard, snapshotProject.masterChannels, signal), dispose: output.dispose };
		} catch (error) {
			await output.dispose();
			throw error;
		}
	};
}

function openWebTracktionProjectPcmStream({ project, omitMedia }: RenderEdit, store: AudioEditorProjectStore,
	{ discard, ...range }: RenderRange, signal: AbortSignal) {
	return openTracktionPcmStream({ sampleRate: project.sampleRate, channelCount: project.masterChannels,
		frameCount: tracktionRenderFrameCount(range), discard }, signal, async (endpoint, renderSignal) => {
			const { withWebTracktionPcmEdit } = await import('./tracktion-web-project-archive.ts');
			const opened = await withWebTracktionPcmEdit(project, store, omitMedia, 'canonical', renderSignal, async (archive, media) => {
				await streamOnTracktionWebHost(archive, range, renderProjection(range), media, renderSignal, endpoint);
				return true;
			});
			if (!opened) throw new Error('Tracktion could not open the project for PCM streaming.');
		});
}

async function renderDesktopFile(desktop: TracktionDesktopRenderBridge, project: SoundscaperProject, store: AudioEditorProjectStore,
	range: TracktionSnapshotRenderRange, signal: AbortSignal) {
	const output = await renderDesktopArchive(desktop, project, store, range, signal, true);
	if (output instanceof ArrayBuffer) throw new Error('Tracktion did not return a render file.');
	const file: WavBlobPcmSource = { size: output.size, slice(start, end) {
		return { arrayBuffer: async () => {
			signal.throwIfAborted();
			return await desktop.readRenderFile({ id: output.id, offset: start, length: end - start });
		} };
	} };
	return { file, dispose: async () => { await desktop.releaseRenderFile(output.id); } };
}

async function renderOnFile(desktop: TracktionDesktopRenderBridge | undefined, { project, omitMedia }: RenderEdit,
	store: AudioEditorProjectStore, range: TracktionSnapshotRenderRange, scratch: TracktionRenderScratch | null,
	{ signal, ...options }: FileRenderOptions) {
	if (desktop) return typeof desktop.readRenderFile === 'function' ? await renderDesktopFile(desktop, project, store, range, signal) : null;
	if (!scratch) return null;
	const dispose = () => scratch.remove();
	try {
		const maximumBytes = tracktionRenderPcmBytes(range.start, range.end, Math.max(2, project.masterChannels)) + 4096;
		const { withWebTracktionPcmEdit } = await import('./tracktion-web-project-archive.ts');
		const file = await withWebTracktionPcmEdit(project, store, omitMedia, 'canonical', signal, (archive, media) =>
			renderFileOnTracktionWebHost(archive, range, renderProjection(range), media, signal, { maximumBytes, ...options, handle: scratch.handle }));
		if (file) return { file, dispose };
	} catch (error) {
		await dispose();
		throw error;
	}
	await dispose();
	return null;
}

export function createTracktionCutPreviewRenderer(store: AudioEditorProjectStore): EngineCutPreviewRenderer {
	return async ({ project, trackId, cutStart, cutEnd, beforeStart, afterEnd, signal }) => {
		signal.throwIfAborted();
		const discard = resolveRenderPreRollFrames(project, beforeStart, 0, { trackId, respectMuteSolo: true });
		const start = beforeStart - discard;
		const end = afterEnd - (cutEnd - cutStart);
		if (cutEnd <= cutStart || !isTracktionCutPreviewTrack(trackId) || !isTracktionSnapshotRenderRange(start, end)) return null;
		return await renderProject(project, { start, end, discard, cutPreview: { trackId, start: cutStart, end: cutEnd } },
			store, signal);
	};
}

export function createTracktionPreparedSpeedRenderer(store: AudioEditorProjectStore): EnginePreparedSpeedRenderer {
	return async ({ project, endFrame, playbackRate, signal }) => {
		return isTracktionPreparedSpeedRender(endFrame, playbackRate)
			? await renderProject(project, { start: 0, end: endFrame, playbackRate, discard: 0 }, store, signal ?? undefined)
			: null;
	};
}

async function renderProject(input: unknown, range: RenderRange, store: AudioEditorProjectStore, signal?: AbortSignal) {
	signal?.throwIfAborted();
	const { discard, ...snapshot } = range;
	const desktop = desktopRenderBridge();
	const edit = projectForTracktionRender(input, Boolean(desktop), snapshot);
	if (!edit) return null;
	const { project } = edit;
	const channelCount = Math.max(2, project.masterChannels);
	const frameCount = tracktionRenderFrameCount(snapshot) - discard;
	if (isTracktionSnapshotRenderRange(snapshot.start, snapshot.end, channelCount)
		&& isTracktionSnapshotRenderRange(0, tracktionRenderFrameCount(snapshot), channelCount)) {
		const bytes = await renderOnHost(edit, store, snapshot, signal);
		if (!bytes) return null;
		if (bytes.byteLength > tracktionSnapshotPcmBytes + 4096) throw new Error('The Tracktion render returned an invalid WAV file.');
		return await readTracktionPcm(new Blob([bytes]), project.sampleRate, project.masterChannels, range, signal);
	}
	const maximum = MAXIMUM_OFFLINE_RENDER_OUTPUT_USEFUL_BINARY_BYTES;
	const resultBytes = tracktionRenderPcmBytes(0, frameCount, project.masterChannels);
	if (!isTracktionFileRenderRange(snapshot.start, snapshot.end, channelCount) || snapshot.playbackRate !== undefined
		|| resultBytes > maximum) return null;
	const renderSignal = signal ?? new AbortController().signal;
	const scratch = desktop ? null : await openTracktionRenderScratch();
	if (!desktop && !scratch) {
		const stream = openWebTracktionProjectPcmStream(edit, store, range, renderSignal);
		try { return await collectTracktionPcm(stream.chunks, stream.sampleRate, frameCount, project.masterChannels); }
		finally { await stream.dispose(); }
	}
	const scratchBytes = tracktionRenderPcmBytes(snapshot.start, snapshot.end, channelCount) + 4096;
	const output = await renderOnFile(desktop, edit, store, snapshot, scratch, { signal: renderSignal,
		...(resultBytes + scratchBytes > maximum && { requireStorage: true }) });
	if (!output) return null;
	try { return await readTracktionPcm(output.file, project.sampleRate, project.masterChannels, range, signal); }
	finally { await output.dispose(); }
}

function mixRange(options: EngineRenderMixOptions): RenderRange | null {
	const { startFrame, endFrame, outputFrames, preRollFrames } = options;
	if (options.joinedRanges || startFrame === undefined || endFrame === undefined || !isTracktionFileRenderRange(startFrame, endFrame)
		|| typeof outputFrames !== 'number' || !Number.isSafeInteger(outputFrames)) return null;
	const tail = outputFrames - (endFrame - startFrame);
	if (tail < 0 || (tail > 0 && !options.includeTail)) return null;
	if (typeof preRollFrames === 'number' && (!Number.isSafeInteger(preRollFrames) || preRollFrames < 0)) return null;
	const discard = typeof preRollFrames === 'number' ? Math.min(startFrame, preRollFrames) : 0;
	const start = startFrame - discard;
	const end = endFrame + tail;
	const isolateStart = preRollFrames === false && start > 0;
	return isTracktionFileRenderRange(start, end) ? { start, end, discard,
		...(options.includeTrackPan === false && { includeTrackPan: false }),
		...((tail > 0 || isolateStart) && { clipInput: { end: endFrame, isolateStart } }) } : null;
}

export function projectForTracktionEdit(input: unknown, projection?: TracktionEditProjection): SoundscaperProject | null {
	return readTracktionEditorEdit(input, projection)?.project ?? null;
}

function renderProjection({ cutPreview, includeTrackPan }: TracktionSnapshotRenderRange): TracktionEditProjection {
	return { ...(cutPreview && { previewTrackId: cutPreview.trackId }), ...(includeTrackPan === false && { includeTrackPan }) };
}

function projectForTracktionRender(input: unknown, desktop: boolean, range: TracktionSnapshotRenderRange): RenderEdit | null {
	const snapshot = readTracktionEditorEdit(input, { renderNativePlugins: desktop, desktopHosted: desktop, ...renderProjection(range) });
	if (!snapshot) return null;
	const { project, effectStateBodies, omitMedia } = snapshot;
	return { project: desktop ? projectForTracktionSavedEffectArchive(project, effectStateBodies) : project, omitMedia };
}

async function renderOnHost({ project, omitMedia }: RenderEdit, store: AudioEditorProjectStore, range: TracktionSnapshotRenderRange,
	signal?: AbortSignal): Promise<ArrayBuffer | null> {
	const desktop = desktopRenderBridge();
	if (desktop) {
		const result = await renderDesktopArchive(desktop, project, store, range, signal);
		if (!(result instanceof ArrayBuffer)) {
			await desktop.releaseRenderFile(result.id);
			throw new Error('Tracktion returned a file for a buffered render.');
		}
		return result;
	}
	const { withWebTracktionPcmEdit } = await import('./tracktion-web-project-archive.ts');
	const renderSignal = signal ?? new AbortController().signal;
	return await withWebTracktionPcmEdit(project, store, omitMedia, 'canonical', renderSignal, (archive, media) =>
		renderOnTracktionWebHost(archive, range, renderProjection(range), media, renderSignal));
}

function desktopRenderBridge(): TracktionDesktopRenderBridge | undefined {
	return (globalThis as typeof globalThis & { soundscaperTracktion?: TracktionDesktopRenderBridge }).soundscaperTracktion;
}

async function renderDesktopArchive(desktop: TracktionDesktopRenderBridge, project: SoundscaperProject, store: AudioEditorProjectStore,
	range: TracktionSnapshotRenderRange, signal?: AbortSignal, stream = false): Promise<ArrayBuffer | TracktionRenderFile> {
	return await serializeDesktopRenders(() => uploadDesktopTracktionArchive({
		begin: (maximumBytes) => desktop.beginRenderArchive({ ...range, maximumBytes, stream, channelCount: Math.max(2, project.masterChannels) }),
		write: desktop.writeRenderArchive, finish: desktop.finishRenderArchive,
		abort: desktop.abortRenderArchive,
	}, project, store, signal, project.nativePluginStates.length > 0));
}

async function readTracktionPcm(source: WavBlobPcmSource, sampleRate: number, channelCount: number, range: RenderRange, signal?: AbortSignal) {
	const frameCount = tracktionRenderFrameCount(range) - range.discard;
	const reader = await tracktionPcmReader(source, sampleRate, Math.max(2, channelCount), range, signal);
	return await collectTracktionPcm(tracktionPcmChunks(reader, range.discard, channelCount, signal), sampleRate, frameCount, channelCount);
}

async function collectTracktionPcm(packets: AsyncIterable<readonly Float32Array[]>, sampleRate: number, frameCount: number, channelCount: number) {
	const result = Array.from({ length: channelCount }, () => new Float32Array(frameCount));
	let written = 0;
	for await (const channels of packets) {
		for (const [index, channel] of channels.entries()) result[index]!.set(channel, written);
		written += channels[0]!.length;
	}
	if (written !== frameCount) throw new Error('The Tracktion render returned incomplete PCM.');
	return { channels: result, sampleRate, frameCount };
}

async function tracktionPcmReader(source: WavBlobPcmSource, sampleRate: number, channelCount: number, range: TracktionSnapshotRenderRange, signal?: AbortSignal) {
	const descriptor = await inspectWavBlobPcm(source, { signal });
	if (descriptor.sampleFormat !== 'float32' || descriptor.channelCount !== channelCount
		|| descriptor.sampleRate !== sampleRate || descriptor.frameCount !== tracktionRenderFrameCount(range)) {
		throw new Error('The Tracktion render returned unexpected PCM geometry.');
	}
	return createWavBlobPcmChunkReader(source, { descriptor });
}

async function* tracktionPcmChunks(reader: ReturnType<typeof createWavBlobPcmChunkReader>, discard: number, channelCount: number, signal?: AbortSignal) {
	for (let index = Math.floor(discard / reader.chunkFrames); index < reader.chunkCount; index += 1) {
		const { channels, frameOffset } = await reader.readChunk(index, { signal });
		const leading = Math.max(0, discard - frameOffset);
		const output = channelCount === 1 ? channels.slice(0, 1) : channels;
		yield leading ? output.map(channel => channel.subarray(leading)) : output;
	}
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import type { ProductAudioMixRenderer } from '../common/editor/controller/export/export-snapshot-renderer.ts';
import { FileSizeWarningRequiredError } from '../common/editor/controller/shared/file-size-warning.ts';
import type { EngineCutPreviewRenderer } from '../common/editor/engine/cut-preview.ts';
import type { EngineSpeedMixRenderer } from '../common/editor/engine/prepared-speed-render.ts';
import type { EngineRenderMixOptions } from '../common/editor/engine/public-api.ts';
import { resolveRenderPreRollFrames } from '../common/editor/engine/rendering-range.ts';
import { exportScapeProject } from '../common/editor/scape-project.js';
import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import { inspectWavBlobPcm } from '../common/editor/wav-import.js';
import { createWavBlobPcmChunkReader } from '../common/editor/wav-pcm-chunk-reader.ts';
import { validateSoundscaperProject, type SoundscaperProject } from './editor-project-validation.ts';
import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';
import type { TracktionEditProjection } from './tracktion-edit-projection.ts';
import { buildLegacyTracktionEdit } from './tracktion-legacy-edit.ts';
import {
	isTracktionCutPreviewTrack, isTracktionSnapshotRenderRange, tracktionSnapshotPcmBytes,
	type TracktionSnapshotRenderRange, type TracktionSnapshotRenderRequest,
} from './tracktion-snapshot-render-contract.ts';
import { createTracktionWebBridge } from './tracktion-web-bridge.ts';

interface TracktionDesktopRenderBridge {
	renderSnapshot(request: TracktionSnapshotRenderRequest): Promise<ArrayBuffer>;
	cancelSnapshotRender(id: string): Promise<void>;
}

type SnapshotRenderer = (archive: Blob, range: TracktionSnapshotRenderRange, signal?: AbortSignal) => Promise<ArrayBuffer>;
type RenderRange = TracktionSnapshotRenderRange & { readonly discard: number };

export function createTracktionAudioMixRenderer(store: AudioEditorProjectStore, render: SnapshotRenderer = renderOnHost): ProductAudioMixRenderer {
	return async (project, options, signal) => {
		signal?.throwIfAborted();
		const range = mixRange(options);
		return range ? await renderProject(project, range, store, render, signal ?? undefined) : null;
	};
}

export function createTracktionCutPreviewRenderer(store: AudioEditorProjectStore): EngineCutPreviewRenderer {
	return async ({ project, trackId, cutStart, cutEnd, beforeStart, afterEnd, signal }) => {
		signal.throwIfAborted();
		const discard = resolveRenderPreRollFrames(project, beforeStart, 0, { trackId, respectMuteSolo: true });
		const start = beforeStart - discard;
		const end = afterEnd - (cutEnd - cutStart);
		if (cutEnd <= cutStart || !isTracktionCutPreviewTrack(trackId) || !isTracktionSnapshotRenderRange(start, end)) return null;
		return await renderProject(project, { start, end, discard, cutPreview: { trackId, start: cutStart, end: cutEnd } },
			store, renderOnHost, signal);
	};
}

export function createTracktionSpeedMixRenderer(store: AudioEditorProjectStore): EngineSpeedMixRenderer {
	return async ({ project, endFrame, signal }) => {
		return isTracktionSnapshotRenderRange(0, endFrame)
			? await renderProject(project, { start: 0, end: endFrame, discard: 0 }, store, renderOnHost, signal ?? undefined)
			: null;
	};
}

async function renderProject(project: unknown, range: RenderRange, store: AudioEditorProjectStore, render: SnapshotRenderer, signal?: AbortSignal) {
	signal?.throwIfAborted();
	const { discard, ...snapshot } = range;
	if (!canStageTracktionEdit(project, snapshot.cutPreview && { previewTrackId: snapshot.cutPreview.trackId })) return null;
	let blob: Blob | null;
	try {
		({ blob } = await exportScapeProject(project, store, { signal, maximumBlobBytes: tracktionSnapshotPcmBytes }));
	} catch (error) {
		if (error instanceof FileSizeWarningRequiredError) return null;
		throw error;
	}
	signal?.throwIfAborted();
	if (!blob) throw new Error('Soundscaper could not stage audio for Tracktion rendering.');
	const bytes = await render(blob, snapshot, signal);
	const channels = await readTracktionPcm(bytes, project.sampleRate, range, signal);
	return { channels, sampleRate: project.sampleRate, frameCount: range.end - range.start - discard };
}

function mixRange(options: EngineRenderMixOptions): RenderRange | null {
	const { startFrame, endFrame, outputFrames, preRollFrames } = options;
	if (options.trackId != null || options.joinedRanges || options.includeMaster === false
		|| options.includeTrackPan === false || options.respectMuteSolo === false
		|| startFrame === undefined || endFrame === undefined || !isTracktionSnapshotRenderRange(startFrame, endFrame)
		|| outputFrames !== endFrame - startFrame) return null;
	if (typeof preRollFrames === 'number' && (!Number.isSafeInteger(preRollFrames) || preRollFrames < 0)) return null;
	const discard = typeof preRollFrames === 'number' ? Math.min(startFrame, preRollFrames) : 0;
	const start = startFrame - discard;
	return isTracktionSnapshotRenderRange(start, endFrame) ? { start, end: endFrame, discard } : null;
}

export function canStageTracktionEdit(project: unknown, projection?: TracktionEditProjection): project is SoundscaperProject {
	try { if (!validateSoundscaperProject(project)) return false; }
	catch (error) {
		if (error instanceof TypeError || error instanceof RangeError) return false;
		throw error;
	}
	try {
		const { edit } = buildLegacyTracktionEdit(project, { ...projection, timelineOnly: true });
		return new TextEncoder().encode(edit).byteLength <= 16 * 1024 * 1024;
	} catch (error) {
		if (error instanceof UnsupportedTracktionProjection) return false;
		throw error;
	}
}

async function renderOnHost(archive: Blob, range: TracktionSnapshotRenderRange, signal?: AbortSignal): Promise<ArrayBuffer> {
	const { soundscaperTracktion } = globalThis as typeof globalThis & { soundscaperTracktion?: TracktionDesktopRenderBridge };
	if (soundscaperTracktion) {
		const id = crypto.randomUUID().replaceAll('-', '');
		const bytes = await archive.arrayBuffer();
		signal?.throwIfAborted();
		const cancel = () => { void soundscaperTracktion.cancelSnapshotRender(id).catch(console.error); };
		signal?.addEventListener('abort', cancel, { once: true });
		try { return await soundscaperTracktion.renderSnapshot({ id, archive: bytes, ...range }); }
		catch (error) { signal?.throwIfAborted(); throw error; }
		finally { signal?.removeEventListener('abort', cancel); }
	}
	const host = createTracktionWebBridge(() => new Worker('/tracktion/tracktion-project-worker.js'));
	const cancel = () => { void host.dispose().catch(console.error); };
	signal?.throwIfAborted();
	signal?.addEventListener('abort', cancel, { once: true });
	try {
		const opened = await host.openPlaybackArchive(archive, range.cutPreview && { previewTrackId: range.cutPreview.trackId });
		signal?.throwIfAborted();
		return await host.renderSnapshot(opened, range);
	} catch (error) { signal?.throwIfAborted(); throw error; }
	finally {
		signal?.removeEventListener('abort', cancel);
		await host.dispose();
	}
}

async function readTracktionPcm(bytes: ArrayBuffer, sampleRate: number, range: TracktionSnapshotRenderRange & { readonly discard: number }, signal?: AbortSignal) {
	if (!(bytes instanceof ArrayBuffer) || bytes.byteLength > tracktionSnapshotPcmBytes + 4096) {
		throw new Error('The Tracktion render returned an invalid WAV file.');
	}
	const blob = new Blob([bytes]);
	const descriptor = await inspectWavBlobPcm(blob, { signal });
	const frameCount = range.end - range.start;
	if (descriptor.sampleFormat !== 'float32' || descriptor.channelCount !== 2
		|| descriptor.sampleRate !== sampleRate || descriptor.frameCount !== frameCount) {
		throw new Error('The Tracktion render returned unexpected PCM geometry.');
	}
	const result = [new Float32Array(frameCount - range.discard), new Float32Array(frameCount - range.discard)];
	const reader = createWavBlobPcmChunkReader(blob, { descriptor });
	for (let index = Math.floor(range.discard / reader.chunkFrames); index < reader.chunkCount; index += 1) {
		const { channels, frameOffset } = await reader.readChunk(index, { signal });
		const leading = Math.max(0, range.discard - frameOffset);
		result[0]!.set(channels[0]!.subarray(leading), frameOffset + leading - range.discard);
		result[1]!.set(channels[1]!.subarray(leading), frameOffset + leading - range.discard);
	}
	return result;
}

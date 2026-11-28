/* SPDX-License-Identifier: AGPL-3.0-only */

import type { ProductAudioMixRenderer } from '../common/editor/controller/export/export-snapshot-renderer.ts';
import { FileSizeWarningRequiredError } from '../common/editor/controller/shared/file-size-warning.ts';
import type { EngineRenderMixOptions } from '../common/editor/engine/public-api.ts';
import { exportScapeProject } from '../common/editor/scape-project.js';
import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import { inspectWavBlobPcm } from '../common/editor/wav-import.js';
import { createWavBlobPcmChunkReader } from '../common/editor/wav-pcm-chunk-reader.ts';
import { validateSoundscaperProject, type SoundscaperProject } from './editor-project-validation.ts';
import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';
import { buildLegacyTracktionEdit } from './tracktion-legacy-edit.ts';
import {
	isTracktionSnapshotRenderRange, tracktionSnapshotPcmBytes,
	type TracktionSnapshotRenderRange, type TracktionSnapshotRenderRequest,
} from './tracktion-snapshot-render-contract.ts';
import { createTracktionWebBridge } from './tracktion-web-bridge.ts';

interface TracktionDesktopRenderBridge {
	renderSnapshot(request: TracktionSnapshotRenderRequest): Promise<ArrayBuffer>;
	cancelSnapshotRender(id: string): Promise<void>;
}

type SnapshotRenderer = (archive: Blob, range: TracktionSnapshotRenderRange, signal?: AbortSignal) => Promise<ArrayBuffer>;

export function createTracktionAudioMixRenderer(store: AudioEditorProjectStore, render: SnapshotRenderer = renderOnHost): ProductAudioMixRenderer {
	return async (project, options, signal) => {
		signal?.throwIfAborted();
		const range = mixRange(options);
		if (!range || !isSupportedProject(project)) return null;
		let blob: Blob | null;
		try {
			({ blob } = await exportScapeProject(project, store, { signal, maximumBlobBytes: tracktionSnapshotPcmBytes }));
		} catch (error) {
			if (error instanceof FileSizeWarningRequiredError) return null;
			throw error;
		}
		signal?.throwIfAborted();
		if (!blob) throw new Error('Soundscaper could not stage the project for Tracktion export.');
		const bytes = await render(blob, { start: range.start, end: range.end }, signal ?? undefined);
		const channels = await readTracktionPcm(bytes, project.sampleRate, range, signal ?? undefined);
		return { channels, sampleRate: project.sampleRate, frameCount: range.end - range.start - range.discard };
	};
}

function mixRange(options: EngineRenderMixOptions): (TracktionSnapshotRenderRange & { readonly discard: number }) | null {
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

function isSupportedProject(project: unknown): project is SoundscaperProject {
	try { if (!validateSoundscaperProject(project)) return false; }
	catch (error) {
		if (error instanceof TypeError || error instanceof RangeError) return false;
		throw error;
	}
	try {
		const { edit } = buildLegacyTracktionEdit(project);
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
		const opened = await host.openPlaybackArchive(archive);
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

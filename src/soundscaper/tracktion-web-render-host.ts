/* SPDX-License-Identifier: AGPL-3.0-only */

import type { TracktionEditProjection } from './tracktion-edit-projection.ts';
import type { TracktionPcmEndpoint } from './tracktion-pcm-stream.ts';
import type { TracktionOpenedProject } from './tracktion-project-contract.ts';
import type { TracktionSnapshotRenderRange, TracktionWebRenderDestination } from './tracktion-snapshot-render-contract.ts';
import type { TracktionMediaSources } from './tracktion-wav-source.ts';
import { createTracktionWebBridge, type TracktionWebBridge } from './tracktion-web-bridge.ts';

const idleLifetimeMs = 15_000;
let idle: { host: TracktionWebBridge; timeout: ReturnType<typeof setTimeout> } | undefined;

export async function renderOnTracktionWebHost(archive: Blob, range: TracktionSnapshotRenderRange, projection: TracktionEditProjection,
	media: TracktionMediaSources, signal: AbortSignal): Promise<ArrayBuffer> {
	return await withWebRenderHost(archive, projection, media, signal, async (host, opened) => {
		const output = await host.renderSnapshot(opened, range);
		if (!(output instanceof ArrayBuffer)) throw new Error('Tracktion did not return buffered render PCM.');
		return output;
	});
}

export async function renderFileOnTracktionWebHost(archive: Blob, range: TracktionSnapshotRenderRange, projection: TracktionEditProjection,
	media: TracktionMediaSources, signal: AbortSignal, destination: TracktionWebRenderDestination & { readonly handle: FileSystemFileHandle }): Promise<Blob> {
	const output = await withWebRenderHost(archive, projection, media, signal, (host, opened) =>
		host.renderSnapshot(opened, range, destination));
	const file = output instanceof Blob ? output : await destination.handle.getFile();
	signal.throwIfAborted();
	if (file.size <= 44 || file.size > destination.maximumBytes) throw new Error('Tracktion did not return a complete render file.');
	return file;
}

export async function streamOnTracktionWebHost(archive: Blob, range: TracktionSnapshotRenderRange, projection: TracktionEditProjection,
	media: TracktionMediaSources, signal: AbortSignal, endpoint: TracktionPcmEndpoint): Promise<void> {
	await withWebRenderHost(archive, projection, media, signal, (host, opened) => host.streamSnapshot(opened, range, endpoint));
}

/** A successful render closes its Edit and can lend its warm WASM host to the next job. */
async function withWebRenderHost<Result>(archive: Blob, projection: TracktionEditProjection, media: TracktionMediaSources, signal: AbortSignal,
	render: (host: TracktionWebBridge, opened: TracktionOpenedProject) => Promise<Result>): Promise<Result> {
	signal?.throwIfAborted();
	const cached = idle;
	idle = undefined;
	if (cached) clearTimeout(cached.timeout);
	const host = cached?.host ?? createTracktionWebBridge(() => new Worker('/tracktion/tracktion-project-worker.js'));
	const cancel = () => { void host.dispose().catch(console.error); };
	signal?.addEventListener('abort', cancel, { once: true });
	try {
		const opened = await host.openPlaybackArchive(archive, projection, signal, media, true);
		signal?.throwIfAborted();
		const audio = await render(host, opened);
		// Closing releases the temporary files and retires the worker if WASM memory grew.
		const closed = await host.request({ kind: 'close', sessionId: opened.sessionId }).then(() => true, () => false);
		signal?.throwIfAborted();
		if (closed && !idle) idle = { host, timeout: setTimeout(() => {
			idle = undefined;
			void host.dispose().catch(console.error);
		}, idleLifetimeMs) };
		return audio;
	} catch (error) { signal?.throwIfAborted(); throw error; }
	finally {
		signal?.removeEventListener('abort', cancel);
		if (idle?.host !== host) await host.dispose();
	}
}

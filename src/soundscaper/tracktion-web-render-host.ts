/* SPDX-License-Identifier: AGPL-3.0-only */

import type { TracktionEditProjection } from './tracktion-edit-projection.ts';
import type { TracktionSnapshotRenderRange } from './tracktion-snapshot-render-contract.ts';
import type { TracktionMediaSources } from './tracktion-wav-source.ts';
import { createTracktionWebBridge, type TracktionWebBridge } from './tracktion-web-bridge.ts';

const idleLifetimeMs = 15_000;
let idle: { host: TracktionWebBridge; timeout: ReturnType<typeof setTimeout> } | undefined;

/** A successful render closes its Edit and can lend its warm WASM host to the next job. */
export async function renderOnTracktionWebHost(archive: Blob, range: TracktionSnapshotRenderRange, projection: TracktionEditProjection,
	media: TracktionMediaSources, signal: AbortSignal): Promise<ArrayBuffer> {
	signal?.throwIfAborted();
	const cached = idle;
	idle = undefined;
	if (cached) clearTimeout(cached.timeout);
	const host = cached?.host ?? createTracktionWebBridge(() => new Worker('/tracktion/tracktion-project-worker.js'));
	const cancel = () => { void host.dispose().catch(console.error); };
	signal?.addEventListener('abort', cancel, { once: true });
	try {
		const opened = await host.openPlaybackArchive(archive, projection, signal, media);
		signal?.throwIfAborted();
		const audio = await host.renderSnapshot(opened, range);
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

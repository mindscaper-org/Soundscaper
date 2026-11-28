/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import type { TracktionEditorPlayback } from './tracktion-editor-engine.ts';
import type { TracktionOpenedProject, TracktionProjectBridge } from './tracktion-project-contract.ts';
import { createTracktionWebBridge } from './tracktion-web-bridge.ts';

interface DesktopPlaybackBridge extends TracktionProjectBridge {
	openPlayback(archive: ArrayBuffer): Promise<TracktionOpenedProject>;
}

export function createTracktionEditorPlayback(store: AudioEditorProjectStore): TracktionEditorPlayback {
	const desktop = (globalThis as typeof globalThis & { soundscaperTracktion?: DesktopPlaybackBridge }).soundscaperTracktion;
	const host = desktop ? desktopPlayback(desktop) : createTracktionWebBridge(() => new Worker('/tracktion/tracktion-project-worker.js'));
	return {
		...host,
		async open(project, signal) {
			const { exportScapeProject } = await import('../common/editor/scape-project.js');
			const { blob } = await exportScapeProject(project, store, { signal, maximumBlobBytes: 65 * 1024 * 1024 });
			signal.throwIfAborted();
			if (!blob) throw new Error('Soundscaper could not stage the project for Tracktion playback.');
			return (await host.openPlaybackArchive(blob)).sessionId;
		},
	};
}

function desktopPlayback(desktop: DesktopPlaybackBridge) {
	let tail = Promise.resolve();
	let sessionId: string | null = null;
	const serialize = <Value>(operation: () => Promise<Value>): Promise<Value> => {
		const result = tail.then(operation);
		tail = result.then(() => undefined, () => undefined);
		return result;
	};
	const subscribeLoss = desktop.onProjectLost;
	return {
		request: ((command) => serialize(() => desktop.request(command))) as TracktionProjectBridge['request'],
		...(subscribeLoss && { onProjectLost: (listener: Parameters<typeof subscribeLoss>[0]) => subscribeLoss((id, message, clipboard) => {
			if (sessionId === id) sessionId = null;
			listener(id, message, clipboard);
		}) }),
		openPlaybackArchive: (archive: Blob) => serialize(async () => {
			const opened = await desktop.openPlayback(await archive.arrayBuffer());
			sessionId = opened.sessionId;
			return opened;
		}),
		dispose: () => serialize(async () => {
			if (sessionId) await desktop.request({ kind: 'close', sessionId });
			sessionId = null;
		}),
	};
}

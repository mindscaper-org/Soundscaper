/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import type { SoundscaperProject } from './editor-project-validation.ts';
import type { TracktionEditProjection } from './tracktion-edit-projection.ts';
import type { TracktionEditorPlayback } from './tracktion-editor-engine.ts';
import type { TracktionOpenedProject, TracktionProjectBridge } from './tracktion-project-contract.ts';
import { tracktionSnapshotArchiveBytes } from './tracktion-snapshot-render-contract.ts';
import { createTracktionWebBridge } from './tracktion-web-bridge.ts';

interface DesktopPlaybackBridge extends TracktionProjectBridge {
	beginPlaybackArchive(request: Readonly<{ maximumBytes: number; playbackRate: number }>): Promise<Readonly<{ writeId: string; chunkSize: number }>>;
	writePlaybackArchive(request: Readonly<{ writeId: string; offset: number; bytes: Uint8Array }>): Promise<Readonly<{ nextOffset: number }>>;
	finishPlaybackArchive(writeId: string): Promise<Readonly<{ byteLength: number; opened: TracktionOpenedProject }>>;
	abortPlaybackArchive(writeId: string): Promise<boolean>;
}

export function createTracktionEditorPlayback(store: AudioEditorProjectStore): TracktionEditorPlayback {
	const desktop = (globalThis as typeof globalThis & { soundscaperTracktion?: DesktopPlaybackBridge }).soundscaperTracktion;
	const host = desktop ? desktopPlayback(desktop, store) : webPlayback(store);
	return {
		...host,
		async open(project, signal, rate) {
			const projection = rate === undefined ? undefined : { playbackRate: rate };
			if (!(await import('./tracktion-editor-render.ts')).canStageTracktionEdit(project, projection)) return null;
			return await host.stage(project, signal, projection);
		},
	};
}

function webPlayback(store: AudioEditorProjectStore) {
	const host = createTracktionWebBridge(() => new Worker('/tracktion/tracktion-project-worker.js'));
	return { ...host, async stage(project: SoundscaperProject, signal: AbortSignal, projection?: TracktionEditProjection) {
		const { exportScapeProject } = await import('../common/editor/scape-project.js');
		let blob: Blob | null;
		try { ({ blob } = await exportScapeProject(project, store, { signal, maximumBlobBytes: tracktionSnapshotArchiveBytes })); }
		catch (error) {
			const { FileSizeWarningRequiredError } = await import('../common/editor/controller/shared/file-size-warning.ts');
			if (error instanceof FileSizeWarningRequiredError) return null;
			throw error;
		}
		signal.throwIfAborted();
		if (!blob) throw new Error('Soundscaper could not stage the project for Tracktion playback.');
		return (await host.openPlaybackArchive(blob, projection)).sessionId;
	} };
}

function desktopPlayback(desktop: DesktopPlaybackBridge, store: AudioEditorProjectStore) {
	const serialize = serialOperations();
	const serializeUpload = serialOperations();
	let sessionId: string | null = null;
	const subscribeLoss = desktop.onProjectLost;
	return {
		request: ((command) => serialize(() => desktop.request(command))) as TracktionProjectBridge['request'],
		...(subscribeLoss && { onProjectLost: (listener: Parameters<typeof subscribeLoss>[0]) => subscribeLoss((id, message, clipboard) => {
			if (sessionId === id) sessionId = null;
			listener(id, message, clipboard);
		}) }),
		stage: (project: SoundscaperProject, signal: AbortSignal, projection?: TracktionEditProjection) => serializeUpload(async () => {
			const opened = await uploadPlaybackArchive(desktop, project, store, signal, projection?.playbackRate ?? 1,
				(writeId) => serialize(async () => {
					const result = await desktop.finishPlaybackArchive(writeId);
					sessionId = result.opened.sessionId;
					return result;
				}));
			return opened.sessionId;
		}),
		dispose: () => serialize(async () => {
			if (sessionId) await desktop.request({ kind: 'close', sessionId });
			sessionId = null;
		}),
	};
}

function serialOperations() {
	let tail = Promise.resolve();
	return <Value>(operation: () => Promise<Value>): Promise<Value> => {
		const result = tail.then(operation);
		tail = result.then(() => undefined, () => undefined);
		return result;
	};
}

async function uploadPlaybackArchive(desktop: DesktopPlaybackBridge, project: SoundscaperProject, store: AudioEditorProjectStore,
	signal: AbortSignal, playbackRate: number, finish: DesktopPlaybackBridge['finishPlaybackArchive']): Promise<TracktionOpenedProject> {
	const [{ exportScapeProject }, { createDesktopPreparedSave }] = await Promise.all([
		import('../common/editor/scape-project.js'), import('../common/editor/file-save-stream.ts'),
	]);
	let opened: TracktionOpenedProject | undefined;
	const destination = createDesktopPreparedSave({ signal, fileName: 'Tracktion playback', target: { id: 'playback' }, bridge: {
		beginWrite: ({ maximumSize }) => {
			if (maximumSize === undefined) throw new TypeError('A Tracktion playback archive requires a byte limit.');
			return desktop.beginPlaybackArchive({ maximumBytes: maximumSize, playbackRate });
		},
		writeChunk: ({ bytes, ...request }) => desktop.writePlaybackArchive({ ...request,
			bytes: bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice() }),
		abortWrite: (id) => desktop.abortPlaybackArchive(id),
		async finishWrite(id) {
			const abort = () => { void desktop.abortPlaybackArchive(id).catch(() => undefined); };
			signal.addEventListener('abort', abort, { once: true });
			try {
				signal.throwIfAborted();
				const result = await finish(id);
				opened = result.opened;
				return { byteLength: result.byteLength };
			} finally { signal.removeEventListener('abort', abort); }
		},
	} });
	try {
		await exportScapeProject(project, store, { signal, createWritable: (bytes: number) => destination.createWritable(bytes, 'maximum') });
		await destination.commit();
	} catch (error) {
		await destination.abort(error);
		signal.throwIfAborted();
		throw error;
	}
	if (!opened) throw new Error('Tracktion did not open the playback project.');
	return opened;
}

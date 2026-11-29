/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { serializeTracktionOperations, uploadDesktopTracktionArchive, type TracktionDesktopArchiveUpload } from './tracktion-desktop-project-archive.ts';
import type { TracktionEditProjection } from './tracktion-edit-projection.ts';
import type { TracktionLiveEdit } from './tracktion-editor-edit.ts';
import type { TracktionEditorPlayback } from './tracktion-editor-engine.ts';
import type { TracktionOpenedProject, TracktionProjectBridge } from './tracktion-project-contract.ts';
import { createTracktionWebBridge } from './tracktion-web-bridge.ts';

type PlaybackUpload = TracktionDesktopArchiveUpload<TracktionOpenedProject>;
interface DesktopPlaybackBridge extends TracktionProjectBridge {
	beginPlaybackArchive(request: Readonly<{ maximumBytes: number; playbackRate: number }>): Promise<Readonly<{ writeId: string; chunkSize: number }>>;
	writePlaybackArchive: PlaybackUpload['write'];
	finishPlaybackArchive: PlaybackUpload['finish'];
	abortPlaybackArchive: PlaybackUpload['abort'];
}

export function createTracktionEditorPlayback(store: AudioEditorProjectStore): TracktionEditorPlayback {
	const desktop = (globalThis as typeof globalThis & { soundscaperTracktion?: DesktopPlaybackBridge }).soundscaperTracktion;
	const host = desktop ? desktopPlayback(desktop, store) : webPlayback(store);
	let live: { sessionId: string; revision: number; edit: TracktionLiveEdit } | null = null;
	return {
		...host,
		async open(project, signal, rate) {
			const projection = rate === undefined ? undefined : { playbackRate: rate };
			const { readTracktionEditorEdit, readTracktionLiveEdit } = await import('./tracktion-editor-edit.ts');
			const staged = (rate ?? 1) === 1 ? readTracktionLiveEdit(project) : readTracktionEditorEdit(project, projection);
			if (!staged) return null;
			const opened = await host.stage(staged.project, signal, projection);
			live = opened && 'liveEdit' in staged
				? { sessionId: opened.sessionId, revision: opened.project.revision, edit: staged.liveEdit } : null;
			return opened?.sessionId ?? null;
		},
		async refreshPlayingProject(project, sessionId, signal) {
			const current = live;
			if (current?.sessionId !== sessionId) return false;
			const { readTracktionLiveEdit, tracktionLiveClipMove } = await import('./tracktion-editor-edit.ts');
			if (signal?.aborted) return false;
			const next = readTracktionLiveEdit(project)?.liveEdit;
			const change = next && tracktionLiveClipMove(current.edit, next);
			if (!change || !next) return false;
			if (change === 'unchanged') return true;
			live = null;
			const reply = await host.request({ ...change, sessionId, revision: current.revision }).catch(() => null);
			if (reply?.placedClip?.clip.start !== change.start) return false;
			live = { sessionId, revision: reply.revision, edit: next };
			return true;
		},
		async dispose() { live = null; await host.dispose(); },
	};
}

function webPlayback(store: AudioEditorProjectStore) {
	const host = createTracktionWebBridge(() => new Worker('/tracktion/tracktion-project-worker.js'));
	return { ...host, async stage(project: SoundscaperProject, signal: AbortSignal, projection?: TracktionEditProjection) {
		const { withWebTracktionArchive } = await import('./tracktion-web-project-archive.ts');
		return await withWebTracktionArchive(project, store, signal,
			(archive) => host.openPlaybackArchive(archive, projection, signal));
	} };
}

function desktopPlayback(desktop: DesktopPlaybackBridge, store: AudioEditorProjectStore) {
	const serialize = serializeTracktionOperations();
	const serializeUpload = serializeTracktionOperations();
	let sessionId: string | null = null;
	const subscribeLoss = desktop.onProjectLost;
	return {
		request: ((command) => serialize(() => desktop.request(command))) as TracktionProjectBridge['request'],
		...(subscribeLoss && { onProjectLost: (listener: Parameters<typeof subscribeLoss>[0]) => subscribeLoss((id, message, clipboard) => {
			if (sessionId === id) sessionId = null;
			listener(id, message, clipboard);
		}) }),
		stage: (project: SoundscaperProject, signal: AbortSignal, projection?: TracktionEditProjection) => serializeUpload(async () => {
			const opened = await uploadDesktopTracktionArchive({
				begin: (maximumBytes) => desktop.beginPlaybackArchive({ maximumBytes, playbackRate: projection?.playbackRate ?? 1 }),
				write: desktop.writePlaybackArchive, abort: desktop.abortPlaybackArchive,
				finish: (writeId) => serialize(async () => {
					const complete = await desktop.finishPlaybackArchive(writeId);
					sessionId = complete.result.sessionId;
					return complete;
				}),
			}, project, store, signal);
			return opened;
		}),
		dispose: () => serialize(async () => {
			if (sessionId) await desktop.request({ kind: 'close', sessionId });
			sessionId = null;
		}),
	};
}

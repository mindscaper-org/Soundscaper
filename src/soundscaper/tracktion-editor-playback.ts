/* SPDX-License-Identifier: AGPL-3.0-only */

import type { EngineProject } from '../common/editor/engine/types.ts';
import type { PlanarPcm } from '../common/editor/rendered-audio-channels.ts';
import type { ProductAudioMixRenderer } from '../common/editor/engine/product-audio-mix-renderer.ts';
import type { OpenProductAudioMixStream } from '../common/editor/controller/export/export-snapshot-renderer.ts';
import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { serializeTracktionOperations, uploadDesktopTracktionArchive, type TracktionDesktopArchiveUpload } from './tracktion-desktop-project-archive.ts';
import type { TracktionEditProjection, TracktionPlaybackArchiveProjection } from './tracktion-edit-projection.ts';
import type { TracktionLiveEdit } from './tracktion-editor-edit.ts';
import { createTracktionRackSettingsSender, type SendTracktionRackSettings } from './tracktion-editor-rack-settings.ts';
import type { createTracktionDesktopClockedOutput } from './tracktion-desktop-clocked-output.ts';
import type { TracktionSavedEffectAvailability } from './tracktion-effect-contract.ts';
import { projectTracktionAudition } from './tracktion-mix-project.ts';
import type { TracktionOpenedProject, TracktionProjectBridge } from './tracktion-project-contract.ts';
import type { StartOnCaptureClock } from './tracktion-transport.ts';
import type { TracktionMidiAudition } from './tracktion-midi-audition-contract.ts';
import { createTracktionWebBridge } from './tracktion-web-bridge.ts';

export interface TracktionEditorPlayback extends TracktionProjectBridge {
	open(project: EngineProject, signal: AbortSignal, rate?: number): Promise<string | null>;
	openPreparedPcm?(pcm: PlanarPcm, sampleRate: number, signal: AbortSignal): Promise<string>;
	warmEngine?(): void;
	warmMidiAudition?(): void;
	renderMidiAudition?(note: TracktionMidiAudition): Promise<ArrayBuffer>;
	serializeTransport?<Value>(operation: () => Promise<Value>): Promise<Value>;
	onSessionReplaced?(listener: (sessionId: string) => void): () => void;
	setBrowserOutputDevice?(deviceId: string): Promise<void>;
	startOnCaptureClock?: StartOnCaptureClock;
	separateCaptureClockSession?: true;
	refreshPlayingProject?(project: EngineProject, sessionId: string, signal?: AbortSignal | null): Promise<boolean>;
	refreshStoppedProject?(project: EngineProject, sessionId: string, signal: AbortSignal): Promise<boolean>;
	sendRackEffectSettings?: SendTracktionRackSettings;
	dispose(): Promise<void>;
}

type PlaybackUpload = TracktionDesktopArchiveUpload<TracktionOpenedProject>;
interface DesktopPlaybackBridge extends TracktionProjectBridge, Partial<TracktionSavedEffectAvailability> {
	midiAudition(input: TracktionMidiAudition | null): Promise<ArrayBuffer | null>;
	beginPlaybackArchive(request: TracktionPlaybackArchiveProjection & Readonly<{ maximumBytes: number }>): Promise<Readonly<{ writeId: string; chunkSize: number }>>;
	writePlaybackArchive: PlaybackUpload['write'];
	finishPlaybackArchive: PlaybackUpload['finish'];
	abortPlaybackArchive: PlaybackUpload['abort'];
}

export function createTracktionEditorRenderers(store: AudioEditorProjectStore) {
	const renderTimeline: ProductAudioMixRenderer = async (...args) => {
		const { createTracktionAudioMixRenderer } = await import('./tracktion-editor-render.ts');
		return await createTracktionAudioMixRenderer(store)(...args);
	};
	const openTimelineRenderStream: OpenProductAudioMixStream = async request => {
		const { createTracktionAudioMixStream } = await import('./tracktion-editor-render.ts');
		return await createTracktionAudioMixStream(store)(request);
	};
	return { renderTimeline, openTimelineRenderStream };
}

export function createTracktionEditorPlayback(store: AudioEditorProjectStore): TracktionEditorPlayback & {
	audition: TracktionEditorPlayback;
} {
	const desktop = (globalThis as typeof globalThis & { soundscaperTracktion?: DesktopPlaybackBridge }).soundscaperTracktion;
	const supportsSavedEffects = typeof desktop?.checkSavedPlaybackEffects === 'function';
	const host = desktop ? desktopPlayback(desktop, store) : webPlayback(store);
	const serializeTransport = serializeTracktionOperations();
	const rackSettings = createTracktionRackSettingsSender(command => host.request(command));
	const replaced = new Set<(sessionId: string) => void>();
	let currentSession: string | null = null;
	let live: { sessionId: string; revision: number; edit: TracktionLiveEdit } | null = null;
	function adopt(opened: TracktionOpenedProject): void {
		const previous = currentSession;
		currentSession = opened.sessionId;
		rackSettings.clear();
		if (previous) for (const listener of replaced) listener(previous);
	}

	async function refreshEdit(project: EngineProject, sessionId: string, playing: boolean, signal?: AbortSignal | null) {
		const current = live;
		if (current?.sessionId !== sessionId) return false;
		const { readTracktionLiveEdit, tracktionLiveClipMove, tracktionLiveRackChange } = await import('./tracktion-editor-edit.ts');
		if (signal?.aborted || live !== current) return false;
		const next = readTracktionLiveEdit(project, { renderNativePlugins: supportsSavedEffects, desktopHosted: Boolean(desktop) })?.liveEdit;
		if (!next) return false;
		const change = tracktionLiveClipMove(current.edit, next);
		if (change === 'unchanged') return true;
		if (!change) {
			// Runtime controls apply to the playing graph, so stopped rack edits
			// still require a new Edit with the authored plug-in state.
			const control = playing && tracktionLiveRackChange(current.edit, next, project);
			if (!control) return false;
			live = null;
			const reply = await (control.kind === 'setRackEffectSettings' ? rackSettings.send({ ...control, sessionId })
				: host.request({ ...control, sessionId })).catch(() => null);
			if (!reply) return false;
			live = { ...current, edit: next };
			return true;
		}
		live = null;
		const reply = await host.request({ ...change, sessionId, revision: current.revision }).catch(() => null);
		if (reply?.placedClip?.clip.start !== change.start) return false;
		live = { sessionId, revision: reply.revision, edit: next };
		return true;
	}

	const playback: TracktionEditorPlayback = {
		...host,
		serializeTransport,
		sendRackEffectSettings: rackSettings.send,
		onSessionReplaced(listener) { replaced.add(listener); return () => { replaced.delete(listener); }; },
		async open(project, signal, rate) {
			const projection = { ...(rate !== undefined && { playbackRate: rate }),
				...(supportsSavedEffects && { renderNativePlugins: true }), ...(desktop && { desktopHosted: true }) };
			const { readTracktionEditorEdit, readTracktionLiveEdit } = await import('./tracktion-editor-edit.ts');
			const staged = (rate ?? 1) === 1 ? readTracktionLiveEdit(project, projection) : readTracktionEditorEdit(project, projection);
			if (!staged) return null;
			const savedEffects = staged.effectStateBodies.size > 0;
			const snapshot = savedEffects ? (await import('./tracktion-saved-plugin-projection.ts')).projectForTracktionSavedEffectArchive(
				staged.project, staged.effectStateBodies) : staged.project;
			const opened = await host.stage(snapshot, staged.omitMedia, signal,
				supportsSavedEffects ? { ...projection, renderNativePlugins: savedEffects } : projection);
			if (opened) adopt(opened);
			live = opened && 'liveEdit' in staged
				? { sessionId: opened.sessionId, revision: opened.project.revision, edit: staged.liveEdit } : null;
			return opened?.sessionId ?? null;
		},
		async openPreparedPcm(pcm, sampleRate, signal) {
			const [{ tracktionPreparedPcmEdit }, { tracktionStagedSourceStore }] = await Promise.all([
				import('./tracktion-prepared-pcm-edit.ts'), import('./tracktion-staged-sources.ts'),
			]);
			signal.throwIfAborted();
			const { project, buffers } = tracktionPreparedPcmEdit(pcm, sampleRate);
			const opened = await host.stage(project, () => false, signal, undefined, tracktionStagedSourceStore(store, project, buffers));
			if (!opened) throw new Error('Tracktion could not open the prepared preview.');
			live = null;
			adopt(opened);
			return opened.sessionId;
		},
		refreshPlayingProject: (project, sessionId, signal) => refreshEdit(project, sessionId, true, signal),
		refreshStoppedProject: (project, sessionId, signal) => refreshEdit(project, sessionId, false, signal),
		async dispose() {
			live = null;
			currentSession = null;
			rackSettings.clear();
			replaced.clear();
			await serializeTransport(host.dispose);
		},
	};
	return { ...playback, audition: {
		...playback,
		async open(project, signal, rate) {
			const preview = projectTracktionAudition(project);
			return preview && await playback.open(preview, signal, rate);
		},
		// The timeline controller owns the shared host.
		dispose: async () => {},
	} };
}

function webPlayback(store: AudioEditorProjectStore) {
	const host = createTracktionWebBridge(() => new Worker('/tracktion/tracktion-project-worker.js'));
	return { ...host, warmMidiAudition: host.warmEngine, async stage(project: SoundscaperProject, omitMedia: (sourceId: string) => boolean, signal: AbortSignal,
		projection?: TracktionEditProjection, input = store) {
		const { withWebTracktionPcmEdit } = await import('./tracktion-web-project-archive.ts');
		return await withWebTracktionPcmEdit(project, input, omitMedia, 'live', signal,
			(archive, media) => host.openPlaybackArchive(archive, projection, signal, media));
	} };
}

function desktopPlayback(desktop: DesktopPlaybackBridge, store: AudioEditorProjectStore) {
	const serialize = serializeTracktionOperations();
	const serializeUpload = serializeTracktionOperations();
	let sessionId: string | null = null;
	let clockedOutput: ReturnType<typeof createTracktionDesktopClockedOutput> | undefined;
	const subscribeLoss = desktop.onProjectLost;
	const request: TracktionProjectBridge['request'] = command => {
		if (command.kind === 'stop' || command.kind === 'close') clockedOutput?.stop(command.sessionId);
		return serialize(async () => {
			const reply = await desktop.request(command);
			if (command.kind === 'close' && sessionId === command.sessionId) sessionId = null;
			return reply;
		});
	};
	return {
		request,
		warmMidiAudition() { void desktop.midiAudition(null).catch(() => undefined); },
		async renderMidiAudition(note: TracktionMidiAudition) {
			const result = await desktop.midiAudition(note);
			if (!result) throw new Error('Tracktion did not return the piano audition PCM.');
			return result;
		},
		...((typeof __SCAPE_DESKTOP_RENDERER__ === 'undefined' || __SCAPE_DESKTOP_RENDERER__) ? {
			separateCaptureClockSession: true as const,
			async startOnCaptureClock(...args: Parameters<NonNullable<TracktionEditorPlayback['startOnCaptureClock']>>) {
				const { createTracktionDesktopClockedOutput } = await import('./tracktion-desktop-clocked-output.ts');
				clockedOutput ??= createTracktionDesktopClockedOutput(request);
				await clockedOutput.startOnCaptureClock(...args);
			},
		} : {}),
		...(subscribeLoss && { onProjectLost: (listener: Parameters<typeof subscribeLoss>[0]) => subscribeLoss((id, message, clipboard) => {
			clockedOutput?.stop(id);
			if (sessionId === id) sessionId = null;
			listener(id, message, clipboard);
		}) }),
		stage: (project: SoundscaperProject, omitMedia: (sourceId: string) => boolean, signal: AbortSignal,
			projection?: TracktionEditProjection, input = store) => serializeUpload(async () => {
			const savedEffects = projection?.renderNativePlugins === true;
			const { withDesktopTracktionMidiSources } = await import('./tracktion-desktop-generated-midi.ts');
			return await withDesktopTracktionMidiSources(project, input, omitMedia, signal, mediaStore => uploadDesktopTracktionArchive({
				begin: (maximumBytes) => desktop.beginPlaybackArchive({ maximumBytes, playbackRate: projection?.playbackRate ?? 1,
					...(savedEffects ? { savedEffects } : { pcm: true }) }),
				write: desktop.writePlaybackArchive, abort: desktop.abortPlaybackArchive,
				finish: (writeId) => serialize(async () => {
					const complete = await desktop.finishPlaybackArchive(writeId);
					sessionId = complete.result.sessionId;
					return complete;
				}),
			}, project, mediaStore, signal, savedEffects, savedEffects ? undefined : { omitMedia }));
		}),
		dispose: () => serialize(async () => {
			clockedOutput?.stop();
			if (sessionId) await desktop.request({ kind: 'close', sessionId });
			sessionId = null;
		}),
	};
}

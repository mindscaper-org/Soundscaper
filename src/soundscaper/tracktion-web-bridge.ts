/* SPDX-License-Identifier: AGPL-3.0-only */

import { PROJECT_COMMAND_COPY_BY_LOCALE } from '../common/i18n/project-command-copy.js';
import { readParallelStackPreferences } from '../common/editor/engine/parallel-stack-preferences.ts';
import type { EngineAudioContext } from '../common/editor/engine/public-api.ts';
import { raceAbortableRead } from '../common/foundation/abort-race.ts';

import type { TracktionAudioBuffers } from './tracktion-audio-queue.ts';
import type { TracktionEditProjection } from './tracktion-edit-projection.ts';
import { isTracktionHostedOutputRate } from './tracktion-hosted-output-contract.ts';
import { answerTracktionMediaRead, type TracktionMediaRequest } from './tracktion-media-wire.ts';
import type { TracktionPcmEndpoint } from './tracktion-pcm-stream.ts';
import type {
	TracktionBrowserPlaybackEnd, TracktionOpenedProject, TracktionProjectBridge, TracktionProjectCommand, TracktionProjectPage, TracktionProjectReply,
	TracktionTransportObservation, TracktionTransportView,
} from './tracktion-project-contract.ts';
import { createTracktionStartGate, startTracktionPlayback, startTracktionRecording, type StartOnCaptureClock } from './tracktion-transport.ts';
import type { TracktionSnapshotRenderRange, TracktionWebRenderDestination, TracktionWebRenderProgress } from './tracktion-snapshot-render-contract.ts';
import { TracktionWebAudio } from './tracktion-web-audio.ts';
import type { TracktionLocalProject } from './tracktion-web-project-library.ts';
import type { TracktionMediaSources } from './tracktion-wav-source.ts';
import { requireTracktionWebUpload, validateTracktionWebWave } from './tracktion-web-upload.ts';
import {
	tracktionWebPlaybackArchiveBytes, tracktionWebPlaybackCapacityCode, TracktionWebPlaybackCapacityError,
} from './tracktion-web-playback-capacity.ts';

type WorkerReply = Readonly<{ id: number; value?: unknown; output?: ArrayBuffer; outputFile?: Blob; error?: string; detail?: string;
	releaseEngine?: true; transport?: TracktionTransportObservation }>;
type WorkerMessage = WorkerReply | TracktionBrowserPlaybackEnd | TracktionMediaRequest | TracktionWebRenderProgress | Readonly<{ fatal: string }>;
type Reply = TracktionProjectReply<TracktionProjectCommand>;
type WorkerRequestOptions = Readonly<{
	input?: ArrayBuffer | Blob | (() => Promise<ArrayBuffer>);
	buffers?: TracktionAudioBuffers;
	signal?: AbortSignal;
	media?: TracktionMediaSources;
	renderInput?: true;
	renderFile?: FileSystemFileHandle;
	pcmStream?: TracktionPcmEndpoint;
	requireRenderStorage?: true;
	onRenderProgress?: (value: number) => void;
}>;

const copy = PROJECT_COMMAND_COPY_BY_LOCALE.en;
const handle = () => crypto.randomUUID().replaceAll('-', '');
const nativeClipNameByteLimit = 512;
const projectNameLimit = 128;
type ClockedOutput = Readonly<{ context: EngineAudioContext; startFrame: SharedArrayBuffer }>;

export interface TracktionWebBridge extends TracktionProjectBridge {
	warmEngine(): void;
	openPlaybackArchive(archive: Blob, projection?: TracktionEditProjection, signal?: AbortSignal, media?: TracktionMediaSources,
		renderInput?: true): Promise<TracktionOpenedProject>;
	renderSnapshot(opened: TracktionOpenedProject, range: TracktionSnapshotRenderRange,
		destination?: TracktionWebRenderDestination): Promise<ArrayBuffer | Blob | undefined>;
	streamSnapshot(opened: TracktionOpenedProject, range: TracktionSnapshotRenderRange, endpoint: TracktionPcmEndpoint): Promise<void>;
	setBrowserOutputDevice?(deviceId: string): Promise<void>;
	startOnCaptureClock: StartOnCaptureClock;
	dispose(): Promise<void>;
}

export function createTracktionWebBridge(createWorker: () => Worker): TracktionWebBridge {
	const pending = new Map<number, Readonly<{ resolve(reply: WorkerReply): void; reject(error: Error): void;
		onRenderProgress?: (value: number) => void; renewMediaDeadline?: () => void }>>();
	const audio = new TracktionWebAudio();
	let project: Readonly<{ sessionId: string; name: string; sampleRate: number }> | undefined;
	let sequence = 0;
	let worker: Worker | undefined;
	let playbackId: number | undefined;
	let activeMedia: number | undefined;
	const mediaSources = new Map<number, TracktionMediaSources>();
	const interruptionListeners = new Set<() => void>();
	const playbackEndListeners = new Set<(sessionId: string, transport: TracktionTransportObservation) => void>();
	const projectLossListeners = new Set<(sessionId: string, message: string) => void>();
	async function releaseMedia(id?: number): Promise<void> {
		if (id === undefined) return;
		const sources = mediaSources.get(id);
		if (!sources) return;
		mediaSources.delete(id);
		await Promise.allSettled([...sources.values()].map(source => source.close()));
	}

	function disposeWorker(opened: Worker, error: Error): boolean {
		if (worker !== opened) return false;
		worker = undefined;
		opened.terminate();
		for (const request of pending.values()) request.reject(error);
		for (const id of mediaSources.keys()) void releaseMedia(id);
		activeMedia = undefined;
		return true;
	}

	function retireWorker(opened: Worker, error: Error): void {
		if (!disposeWorker(opened, error)) return;
		const lost = project;
		project = undefined;
		playbackId = undefined;
		void audio.close(error).catch(() => undefined);
		if (lost) {
			for (const listener of projectLossListeners) listener(lost.sessionId, error.message);
		}
	}

	async function publishPlaybackEnd({ playbackEnded, transport }: TracktionBrowserPlaybackEnd): Promise<void> {
		const current = project;
		if (!current || playbackId !== playbackEnded || !await audio.finishPlayback()) return;
		if (project !== current || playbackId !== playbackEnded) return;
		playbackId = undefined;
		for (const listener of playbackEndListeners) listener(current.sessionId, transport);
	}

	function startWorker(): Worker {
		const opened = createWorker();
		opened.addEventListener('message', ({ data }: MessageEvent<WorkerMessage>) => {
			if (opened !== worker) return;
			if ('fatal' in data) {
				retireWorker(opened, new Error(data.fatal));
				return;
			}
			if ('playbackEnded' in data) {
				void publishPlaybackEnd(data).catch(() => undefined);
				return;
			}
			if ('mediaRead' in data) {
				const renew = data.commandId === undefined ? undefined : pending.get(data.commandId)?.renewMediaDeadline;
				void answerTracktionMediaRead(data, mediaSources.get(data.mediaRead), renew).catch((error: unknown) => {
					if (data.mediaRead === activeMedia) retireWorker(opened, error instanceof Error ? error : new Error(String(error)));
				});
				return;
			}
			const request = pending.get(data.id);
			if (!request) return;
			if ('renderProgress' in data) {
				if (data.renderProgress > 0 && data.renderProgress < 1) request.onRenderProgress?.(data.renderProgress);
				return;
			}
			if (data.error === tracktionWebPlaybackCapacityCode) request.reject(new TracktionWebPlaybackCapacityError());
			else if (data.error) request.reject(new Error(data.error === 'QuotaExceededError' ? copy.projectSaveStorageFull : data.detail ?? data.error));
			else request.resolve(data);
		});
		opened.addEventListener('error', (event) => {
			retireWorker(opened, new Error(event.message || 'The Tracktion browser worker stopped'));
		});
		return opened;
	}

	async function send(
		request: Readonly<Record<string, unknown>>,
		{ input, buffers, signal, media, renderInput, renderFile, requireRenderStorage, onRenderProgress, pcmStream }: WorkerRequestOptions = {},
	): Promise<WorkerReply> {
		signal?.throwIfAborted();
		const engine = worker ??= startWorker();
		const id = ++sequence;
		if (media?.size) mediaSources.set(id, media);
		let deadline: number | undefined;
		const renewDeadline = () => {
			if (worker !== engine || !pending.has(id)) return;
			window.clearTimeout(deadline);
			deadline = window.setTimeout(() => retireWorker(engine, new Error('The Tracktion browser worker did not respond')), 60_000);
		};
		const cancel = () => { if (worker === engine && pending.has(id)) engine.postMessage({ cancelPlaybackArchive: id }); };
		try {
			return await new Promise((resolve, reject) => {
			pending.set(id, { resolve, reject, onRenderProgress, renewMediaDeadline: request.kind === 'renderPcm' ? renewDeadline : undefined });
				const post = (body?: ArrayBuffer | Blob) => {
					if (request.kind !== 'renderPcmFile' && !pcmStream) renewDeadline();
					engine.postMessage({ id, request, input: body, audio: buffers,
						...(media?.size && { media: [...media.keys()], renderInput }),
						...(renderFile && { renderFile }), ...(requireRenderStorage && { requireRenderStorage }), ...(pcmStream && { pcmStream }) },
					[...(body instanceof ArrayBuffer ? [body] : []), ...(pcmStream ? [pcmStream.ready] : [])]);
					signal?.addEventListener('abort', cancel, { once: true });
				};
				if (typeof input === 'function') {
					void input().then((bytes) => {
						if (worker === engine && pending.has(id)) post(bytes);
					}).catch(reject);
				} else post(input);
			});
		} catch (error) {
			await releaseMedia(id);
			signal?.throwIfAborted();
			throw error;
		} finally {
			signal?.removeEventListener('abort', cancel);
			window.clearTimeout(deadline);
			pending.delete(id);
		}
	}

	async function execute(command: TracktionProjectCommand, clock?: ClockedOutput): Promise<unknown> {
		if (command.kind === 'create' || command.kind === 'open') {
			const selection = command.kind === 'create'
				? { id: handle(), name: await chooseProjectName() }
				: await chooseProject();
			if (!selection?.name) return null;
			const request = { ...command, project: selection.id };
			const reply = await send(command.kind === 'create' ? { ...request, name: selection.name } : request);
			return await describeOpened(selection.name, reply, command.kind === 'create');
		}

		const { sessionId, ...request } = command;
		if (project?.sessionId !== sessionId) throw new Error('This Tracktion project handle has expired');
		const current = project;
		const sendToProject = async (message: Readonly<Record<string, unknown>>, input?: ArrayBuffer, buffers?: TracktionAudioBuffers) => {
			if (project !== current) throw new Error('This Tracktion project handle has expired');
			return await send(message, { input, buffers });
		};
		if (request.kind === 'prepareOutput') {
			const sampleRate = clock?.context.sampleRate ?? (isTracktionHostedOutputRate(current.sampleRate) ? current.sampleRate : 48_000);
			const format = clock || sampleRate !== current.sampleRate ? { ...request, sampleRate } : request;
			const [, reply] = await Promise.all([audio.prepare(sampleRate, clock?.context), sendToProject(format)]);
			return reply.value;
		}
		const startsPlayback = request.kind === 'play' || request.kind === 'playSelection';
		if (startsPlayback || (request.kind === 'seek' && audio.playing)) {
			const { enabled, pipelineFrames } = readParallelStackPreferences();
			const buffers = { output: audio.outputBuffer(), ...(enabled && { pipelineFrames }) };
			const { id, value } = await sendToProject(request, undefined, buffers).catch(async (error: unknown) => {
				if (startsPlayback && project === current && !audio.playing) await audio.stop().catch(() => undefined);
				throw error;
			});
			try {
				const playing = (value as TracktionTransportView).playing;
				playbackId = playing ? id : undefined;
				if (playing) audio.connect(clock ? { ...buffers, startFrame: clock.startFrame } : buffers);
				else await audio.stop();
			} catch (error) {
				playbackId = undefined;
				await Promise.allSettled([audio.stop(), sendToProject({ kind: 'stop' })]);
				throw error;
			}
			return value;
		}
		if (request.kind === 'startRecording') {
			if (audio.playing) throw new Error('Stop browser audio before starting a Tracktion recording');
			let started = false;
			try {
				const buffers = await audio.microphoneBuffers(current.sampleRate);
				const value = await startTracktionRecording(async () => {
					const { value } = await sendToProject(request, undefined, buffers);
					return value as TracktionTransportView;
				});
				started = true;
				audio.connect(buffers, () => {
					for (const listener of interruptionListeners) listener();
				});
				return value;
			} catch (error) {
				const stopping = audio.stop().catch(() => undefined);
				if (started) await sendToProject({ kind: 'finishRecording', revision: request.revision, discard: true }).catch(() => undefined);
				await stopping;
				throw error;
			}
		}
		if (request.kind === 'finishRecording') {
			audio.sealCapture();
			const { value } = await sendToProject(request);
			await audio.stop();
			return value;
		}

		if (request.kind === 'import') {
			const wave = await chooseFile('.wav,audio/wav', copy.importAudio);
			if (!wave) return null;
			requireTracktionWebUpload(wave.size, 'WAV');
			const stem = wave.name.replace(/\.wav$/iu, '') || wave.name;
			const { read } = new TextEncoder().encodeInto(stem, new Uint8Array(nativeClipNameByteLimit));
			const bytes = await wave.arrayBuffer();
			validateTracktionWebWave(bytes);
			return (await sendToProject({ ...request, kind: 'importFile', asset: handle(), name: stem.slice(0, read) }, bytes)).value;
		}
		if (request.kind === 'render' || request.kind === 'archive') {
			const reply = await sendToProject({ ...request, asset: handle() });
			if (!reply.output) throw new Error('The Tracktion browser worker did not return a file');
			download(reply.output, current.name, request.kind === 'archive' ? 'zip' : 'wav');
			return reply.value;
		}
		const engine = worker;
		const reply = await sendToProject(request);
		if (request.kind === 'stop') {
			playbackId = undefined;
			await audio.stop();
		}
		if (request.kind !== 'close') return reply.value;
		project = undefined;
		playbackId = undefined;
		const previousMedia = activeMedia;
		activeMedia = undefined;
		await releaseMedia(previousMedia);
		if (reply.releaseEngine && engine) disposeWorker(engine, new Error('This Tracktion project handle has expired'));
		await audio.close();
		return null;
	}

	async function describeOpened(name: string, reply: WorkerReply, initiallyUnsaved: boolean): Promise<TracktionOpenedProject> {
		const opened = worker;
		playbackId = undefined;
		const previousMedia = activeMedia;
		activeMedia = mediaSources.has(reply.id) ? reply.id : undefined;
		await releaseMedia(previousMedia);
		await audio.close();
		if (!opened || worker !== opened) throw new Error('The Tracktion browser worker stopped while opening the project');
		const page = reply.value as TracktionProjectPage;
		const sessionId = handle();
		project = { sessionId, name, sampleRate: page.sampleRate };
		return { sessionId, name, project: page, initiallyUnsaved, ...(reply.transport && { transport: reply.transport }) };
	}

	return {
		warmEngine() {
			if (globalThis.crossOriginIsolated === false) return;
			try { worker ??= startWorker(); }
			catch { /* The next playback request reports startup errors. */ }
		},
		setBrowserOutputDevice: (deviceId) => audio.setOutputDevice(deviceId),
		async startOnCaptureClock(sessionId, context, confirmStartFrame, signal) {
			const gate = createTracktionStartGate(context);
			const clock = { context, startFrame: gate.shared };
			const request = ((command) => execute(command, clock)) as TracktionProjectBridge['request'];
			try {
				const transport = await startTracktionPlayback({ request }, sessionId, undefined, signal);
				const start = await raceAbortableRead(() => confirmStartFrame(transport.latencyFrames ?? 0), signal, 'immediate');
				signal.throwIfAborted();
				gate.release(start);
			} catch (error) {
				await execute({ kind: 'stop', sessionId }).catch(() => undefined);
				throw error;
			}
		},
		async openPlaybackArchive(archive, projection, signal, media, renderInput) {
			if (!archive.size) throw new Error('Choose a nonempty Scape file for Tracktion');
			if (archive.size > tracktionWebPlaybackArchiveBytes) throw new TracktionWebPlaybackCapacityError();
			const name = 'Soundscaper playback';
			const reply = await send({ kind: 'openPlaybackArchive', project: handle(), name,
				projection: { ...projection, timelineOnly: true } }, { input: archive, signal, media, renderInput });
			return await describeOpened(name, reply, true);
		},
		async renderSnapshot(opened, { start, end, cutPreview, clipInput, playbackRate }, destination) {
			if (project?.sessionId !== opened.sessionId) throw new Error('This Tracktion project handle has expired');
			let revision = opened.project.revision;
			if (cutPreview) ({ revision } = await execute({ kind: 'deleteRange', sessionId: opened.sessionId, revision,
				mode: 'allTracks', trackId: null, start: cutPreview.start, end: cutPreview.end }) as { revision: number });
			const reply = await send({ kind: destination ? 'renderPcmFile' : 'renderPcm', revision, asset: handle(), start, end,
				...(clipInput && { clipInput }), ...(playbackRate !== undefined && { playbackRate }),
				...(destination && { maximumBytes: destination.maximumBytes }) },
			{ renderFile: destination?.handle, requireRenderStorage: destination?.requireStorage, onRenderProgress: destination?.onProgress });
			if (destination) return reply.outputFile;
			if (!reply.output) throw new Error('The Tracktion browser worker did not return float PCM');
			return reply.output;
		},
		async streamSnapshot(opened, { start, end, clipInput }, pcmStream) {
			if (project?.sessionId !== opened.sessionId) throw new Error('This Tracktion project handle has expired');
			await send({ kind: 'renderPcmStream', revision: opened.project.revision, start, end, ...(clipInput && { clipInput }) }, { pcmStream });
		},
		async dispose() {
			if (worker) disposeWorker(worker, new Error('The Tracktion playback session closed'));
			project = undefined;
			playbackId = undefined;
			await audio.close();
		},
		async request<Command extends TracktionProjectCommand>(command: Command): Promise<TracktionProjectReply<Command>> {
			return await execute(command) as Reply as TracktionProjectReply<Command>;
		},
		onRecordingInterrupted(listener) {
			interruptionListeners.add(listener);
			return () => { interruptionListeners.delete(listener); };
		},
		onPlaybackEnded(listener) {
			playbackEndListeners.add(listener);
			return () => { playbackEndListeners.delete(listener); };
		},
		onProjectLost(listener) {
			projectLossListeners.add(listener);
			return () => { projectLossListeners.delete(listener); };
		},
		async openArchive(legacy = false): Promise<TracktionOpenedProject | null> {
			const archive = legacy ? await chooseFile('.sscape,.scape,application/vnd.soundscaper.scape+zip', copy.openLegacySoundscaperProject)
				: await chooseFile('.zip,application/zip', copy.openTracktionArchive);
			if (!archive) return null;
			requireTracktionWebUpload(archive.size, legacy ? 'Scape' : 'ZIP');
			const stem = archive.name.replace(legacy ? /\.(?:sscape|scape)$/iu : /\.zip$/iu, '').slice(0, projectNameLimit);
			// Truncation can leave half of a Unicode character at the end.
			const name = stem.replace(/[\uD800-\uDBFF]$/u, '').trim() || copy.untitledProject;
			const request = legacy ? { kind: 'openLegacyArchive', project: handle(), name }
				: { kind: 'openArchive', project: handle(), name, asset: handle() };
			const reply = await send(request, { input: () => archive.arrayBuffer() });
			return await describeOpened(name, reply, true);
		},
	};
}

async function chooseProjectName(): Promise<string | undefined> {
	const embedded = window.self !== window.top;
	const draft = embedded ? copy.untitledProject : window.prompt(copy.projectName, copy.untitledProject);
	if (draft === null) return undefined;
	if (!embedded && draft.trim().length <= projectNameLimit) return draft.trim();

	const dialog = document.createElement('dialog');
	dialog.setAttribute('aria-label', copy.newProject);
	const label = document.createElement('label');
	label.textContent = copy.projectName;
	const name = document.createElement('input');
	name.value = draft;
	name.autofocus = true;
	label.append(name);
	const create = projectDialogButton(dialog, copy.newProject, 'create');
	const guidance = document.createElement('p');
	guidance.id = 'tracktion-project-name-length';
	guidance.textContent = `Shorten the project name to ${projectNameLimit} characters or fewer. Some characters, including emoji, count as more than one.`;
	const validate = () => {
		const overlong = name.value.trim().length > projectNameLimit;
		name.setAttribute('aria-invalid', String(overlong));
		if (overlong) name.setAttribute('aria-describedby', guidance.id);
		else name.removeAttribute('aria-describedby');
		guidance.hidden = !overlong;
		create.disabled = overlong;
	};
	validate();
	name.addEventListener('input', validate);
	name.addEventListener('keydown', (event) => {
		if (event.key !== 'Enter' || event.isComposing) return;
		event.preventDefault();
		create.click();
	});
	dialog.append(label, guidance, create, projectDialogButton(dialog, copy.cancel));
	const choice = showProjectDialog(dialog);
	name.select();
	return await choice === 'create' ? name.value.trim() : undefined;
}

function chooseFile(accept: string, label: string): Promise<File | null> {
	if (navigator.userActivation?.isActive !== false) return requestFile(accept);
	const dialog = document.createElement('dialog');
	dialog.setAttribute('aria-label', label);
	const choose = projectDialogButton(dialog, label, 'choose');
	dialog.append(choose, projectDialogButton(dialog, copy.cancel));
	return new Promise((resolve, reject) => {
		// The original gesture can expire while the user reads a native confirmation.
		choose.addEventListener('click', () => { resolve(requestFile(accept)); }, { once: true });
		void showProjectDialog(dialog).then((choice) => {
			if (choice !== 'choose') resolve(null);
		}, reject);
	});
}

function requestFile(accept: string): Promise<File | null> {
	return new Promise((resolve) => {
		const input = document.createElement('input');
		input.type = 'file';
		input.accept = accept;
		input.hidden = true;
		function finish(): void {
			const file = input.files?.[0] ?? null;
			input.remove();
			resolve(file);
		}
		input.addEventListener('change', finish, { once: true });
		input.addEventListener('cancel', finish, { once: true });
		document.body.append(input);
		input.click();
	});
}

const projectChoiceKey = (label: string): string => label.normalize('NFC').replace(/\s+/gu, ' ').trim();

async function chooseProject(): Promise<TracktionLocalProject | null> {
	const { listTracktionProjects } = await import('./tracktion-web-project-library.ts');
	const projects = await listTracktionProjects();
	const dialog = document.createElement('dialog');
	dialog.className = 'tracktion-project-chooser';
	// Enter can still be held when focus moves from the File command to the first project.
	dialog.addEventListener('keydown', (event) => {
		if (event.key === 'Enter' && event.repeat) event.preventDefault();
	});
	const heading = document.createElement('h2');
	heading.textContent = copy.projectsTitle;
	dialog.setAttribute('aria-label', copy.projectsTitle);
	dialog.append(heading);
	const usedLabels = new Set<string>([projectChoiceKey(copy.cancel)]);
	const repeatedNames = new Set<string>();
	for (const { name } of projects) {
		const key = projectChoiceKey(name);
		if (usedLabels.has(key)) repeatedNames.add(key);
		usedLabels.add(key);
	}
	const suffixes = new Map<string, number>();
	let dates: Intl.DateTimeFormat | undefined;
	for (const project of projects) {
		let label = project.name;
		if (repeatedNames.has(projectChoiceKey(project.name))) {
			const updated = new Date(project.updated);
			if (project.updated > 0 && Number.isFinite(updated.getTime())) {
				dates ??= new Intl.DateTimeFormat(document.documentElement.lang || undefined, { dateStyle: 'medium', timeStyle: 'medium' });
				label = `${label} (${dates.format(updated)})`;
			}
			const base = label;
			const key = projectChoiceKey(base);
			let suffix = suffixes.get(key) ?? 0;
			while (usedLabels.has(projectChoiceKey(label))) {
				suffix += 1;
				label = `${base} (${suffix})`;
			}
			suffixes.set(key, suffix);
			usedLabels.add(projectChoiceKey(label));
		}
		dialog.append(projectDialogButton(dialog, label, project.id));
	}
	if (!projects.length) {
		const empty = document.createElement('p');
		empty.textContent = copy.noProjects;
		dialog.append(empty);
	}
	dialog.append(projectDialogButton(dialog, copy.cancel));
	const selected = await showProjectDialog(dialog);
	return projects.find((project) => project.id === selected) ?? null;
}

function projectDialogButton(dialog: HTMLDialogElement, label: string, value = ''): HTMLButtonElement {
	const button = document.createElement('button');
	button.type = 'button';
	button.textContent = label;
	button.value = value;
	button.addEventListener('click', () => dialog.close(value));
	return button;
}

function showProjectDialog(dialog: HTMLDialogElement): Promise<string> {
	return new Promise((resolve) => {
		dialog.addEventListener('close', () => {
			dialog.remove();
			resolve(dialog.returnValue);
		}, { once: true });
		document.body.append(dialog);
		dialog.showModal();
	});
}

function download(bytes: ArrayBuffer, name: string, extension: 'wav' | 'zip'): void {
	const url = URL.createObjectURL(new Blob([bytes], { type: extension === 'wav' ? 'audio/wav' : 'application/zip' }));
	const link = document.createElement('a');
	link.download = `${name}.${extension}`;
	link.href = url;
	link.hidden = true;
	document.body.append(link);
	link.click();
	window.setTimeout(() => {
		link.remove();
		URL.revokeObjectURL(url);
	}, 30_000);
}

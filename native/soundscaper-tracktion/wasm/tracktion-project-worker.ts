/* SPDX-License-Identifier: AGPL-3.0-only */

import type { TracktionAudioBuffers } from '../../../src/soundscaper/tracktion-audio-queue.ts';
import type { TracktionMediaRequest } from '../../../src/soundscaper/tracktion-media-wire.ts';
import type { TracktionPcmEndpoint } from '../../../src/soundscaper/tracktion-pcm-stream.ts';
import type { TracktionBrowserPlaybackEnd, TracktionEditResult, TracktionTransportObservation } from '../../../src/soundscaper/tracktion-project-contract.ts';
import type { TracktionWebRenderProgress } from '../../../src/soundscaper/tracktion-snapshot-render-contract.ts';
import { requireTracktionWebUpload } from '../../../src/soundscaper/tracktion-web-upload.ts';
import { tracktionWebPlaybackCapacityCode, TracktionWebPlaybackCapacityError } from '../../../src/soundscaper/tracktion-web-playback-capacity.ts';

import { TracktionHostedAudio, type HostedAudioRuntime } from './tracktion-hosted-audio.ts';
import { stageWebLegacyTracktionProject, type TracktionLegacyFilesystem } from './tracktion-legacy-project.ts';
import { createTracktionMediaFiles } from './tracktion-media-files.ts';
import { createTracktionRenderOutput } from './tracktion-render-output.ts';
import { createTracktionRenderPcmStream } from './tracktion-render-pcm-stream.ts';

import {
	discardWorkingProject, publishTracktionProject, restoreTracktionProject,
	type WorkingProject,
} from './tracktion-project-store.ts';

interface WasmRuntime extends HostedAudioRuntime {
	FS: TracktionLegacyFilesystem;
	_soundscaper_submit(id: number, pointer: number, length: number): number;
	_soundscaper_create_media_source(path: number, token: number, byteLength: number): number;
	_soundscaper_mount_render_output(): number;
	UTF8ToString(pointer: number): string;
}

interface WasmSettings {
	mainScriptUrlOrBlob: string;
	tracktionReady(): void;
	tracktionCompleted(id: number, pointer: number): void;
	tracktionRenderProgress(id: number, value: number): void;
	tracktionReadMedia(token: number, offset: number, destination: Uint8Array): boolean;
	tracktionReleaseMedia(token: number): void;
	tracktionRenderOutput: ReturnType<typeof createTracktionRenderOutput>['fileOperation'];
	tracktionBeginPcmStream: ReturnType<typeof createTracktionRenderPcmStream>['begin'];
	tracktionWritePcmStream: ReturnType<typeof createTracktionRenderPcmStream>['publish'];
	onAbort(reason: unknown): void;
}

type ProjectCommand = Readonly<{ kind: string; asset?: string }> & Readonly<Record<string, unknown>>;
type CommandMessage = Readonly<{ id: number; request: ProjectCommand; input?: ArrayBuffer | Blob; audio?: TracktionAudioBuffers;
	media?: readonly string[]; renderInput?: true; renderFile?: FileSystemFileHandle; requireRenderStorage?: true; pcmStream?: TracktionPcmEndpoint }>;
type WorkerMessage = CommandMessage | Readonly<{ cancelPlaybackArchive: number }>;
type NativeReply = Readonly<{ error?: string; detail?: string; value?: unknown }>;
type WorkerReply = NativeReply & Readonly<{ output?: ArrayBuffer; outputFile?: Blob; releaseEngine?: true; transport?: TracktionTransportObservation }>;

const scope = globalThis as unknown as {
	location: Location;
	Module: WasmRuntime | WasmSettings;
	postMessage(reply: (WorkerReply & Readonly<{ id: number }>) | TracktionBrowserPlaybackEnd | TracktionMediaRequest | TracktionWebRenderProgress | Readonly<{ fatal: string }>, transfer?: Transferable[]): void;
	importScripts(url: string): void;
	onmessage: ((event: MessageEvent<WorkerMessage>) => void) | null;
};
const core = new URL('edit-core.js', scope.location.href).href;
const encoder = new TextEncoder();
const assetId = /^[0-9a-f]{32}$/;
const maxCommandBytes = 64 * 1024;
let completion: Readonly<{ id: number; resolve: (result: NativeReply) => void }> | undefined;
let failed: Error | undefined;
let activeProject: WorkingProject | undefined;
let activeAudio: TracktionHostedAudio | undefined;
let initialMemoryBytes = 0;
let hasClipboard = false;
let queue = Promise.resolve();
const playbackArchives = new Map<number, AbortController>();
const mediaFiles = createTracktionMediaFiles(request => scope.postMessage({ ...request, commandId: completion?.id }), () => {
	failed ??= new Error('Tracktion could not read source PCM.');
	scope.postMessage({ fatal: failed.message });
	completion?.resolve(hostError(failed));
});
const renderOutput = createTracktionRenderOutput();
const renderPcmStream = createTracktionRenderPcmStream();

const ready = new Promise<void>((resolve) => {
	const startup = new AbortController();
	function abort(reason: unknown): void {
		if (failed) return;
		startup.abort();
		failed = new Error(String(reason));
		scope.postMessage({ fatal: failed.message });
		completion?.resolve({ error: 'host', detail: failed.message });
		resolve();
	}
	// Emscripten's streaming fetch can reject before it calls Module.onAbort.
	globalThis.addEventListener('unhandledrejection', (event) => {
		event.preventDefault();
		abort(event.reason);
	}, { signal: startup.signal });
	scope.Module = {
		mainScriptUrlOrBlob: core,
		tracktionReady() {
			startup.abort();
			initialMemoryBytes = (scope.Module as WasmRuntime).HEAPU8.byteLength;
			resolve();
		},
		tracktionCompleted(id, pointer) {
			const runtime = scope.Module as WasmRuntime;
			try {
				if (completion?.id === id) completion.resolve(pointer === 0
					? { error: 'host', detail: 'Tracktion ran out of memory' }
					: JSON.parse(runtime.UTF8ToString(pointer)) as NativeReply);
			} catch (error) {
				completion?.resolve(hostError(error));
			} finally {
				if (pointer !== 0) runtime._free(pointer);
			}
		},
		tracktionReadMedia: mediaFiles.read,
		tracktionReleaseMedia: mediaFiles.release,
		tracktionRenderOutput: renderOutput.fileOperation,
		tracktionBeginPcmStream: renderPcmStream.begin,
		tracktionWritePcmStream: renderPcmStream.publish,
		tracktionRenderProgress(id, value) {
			if (completion?.id === id) scope.postMessage({ id, renderProgress: value });
		},
		onAbort: abort,
	};
});

function submit(runtime: WasmRuntime, { id, request }: CommandMessage): Promise<NativeReply> {
	const bytes = encoder.encode(JSON.stringify(request));
	if (bytes.length === 0 || bytes.length > maxCommandBytes) throw new Error('The Tracktion command is oversized');
	return new Promise((resolve, reject) => {
		const pointer = runtime._malloc(bytes.length);
		if (pointer === 0) throw new Error('Tracktion ran out of memory');
		try {
			runtime.HEAPU8.set(bytes, pointer);
			completion = { id, resolve };
			if (runtime._soundscaper_submit(id, pointer, bytes.length) === 0) reject(new Error('Tracktion rejected the command'));
		} finally {
			runtime._free(pointer);
		}
	});
}

function hostError(error: unknown): NativeReply {
	if (error instanceof TracktionWebPlaybackCapacityError) return { error: tracktionWebPlaybackCapacityCode, detail: error.message };
	return { error: 'host', detail: error instanceof Error ? error.message : String(error) };
}

function stopAudio(): void {
	activeAudio?.stop();
	activeAudio = undefined;
}

function startPlayback(runtime: WasmRuntime, id: number, audio: TracktionHostedAudio): void {
	audio.start(() => {
		queue = queue.then(async () => {
			if (activeAudio !== audio || failed) return;
			try {
				const reply = await submit(runtime, { id, request: { kind: 'completeHostedPlayback' } });
				if (reply.error) throw new Error(reply.detail ?? reply.error);
				const transport = reply.value as TracktionTransportObservation;
				// A loop change can invalidate the terminal callback before completion runs.
				if (transport.playing) startPlayback(runtime, id, audio);
				else {
					stopAudio();
					scope.postMessage({ playbackEnded: id, transport });
				}
			} finally {
				completion = undefined;
			}
		}).catch((error: unknown) => {
			stopAudio();
			scope.postMessage({ fatal: error instanceof Error ? error.message : String(error) });
		});
	});
}

async function runTransport(runtime: WasmRuntime, message: CommandMessage): Promise<NativeReply> {
	const { kind, discard } = message.request;
	if (kind === 'startRecording' && !message.audio?.capture) throw new Error('Tracktion requires browser microphone audio');
	if (kind === 'finishRecording') {
		activeAudio?.pause();
		if (!discard) await activeAudio?.drain();
	}
	const next = message.audio && new TracktionHostedAudio(runtime, message.audio);
	// A successful seek must send the new playhead's first frames only to the replacement queue.
	const previous = kind === 'seek' && next ? activeAudio : undefined;
	previous?.pause();
	let adopted = false;
	try {
		const reply = await submit(runtime, message);
		if (reply.error) return reply;
		stopAudio();
		const status = reply.value as { playing?: boolean; recording?: boolean } | undefined;
		if (next && (status?.playing || status?.recording)) {
			activeAudio = next;
			adopted = true;
			if (status.recording) next.start();
			else startPlayback(runtime, message.id, next);
		}
		return reply;
	} finally {
		if (!adopted) next?.stop();
		if (previous && activeAudio === previous) previous.resume();
	}
}

async function openProject(runtime: WasmRuntime, message: CommandMessage, signal?: AbortSignal): Promise<WorkerReply> {
	const { request } = message;
	if (typeof request.project !== 'string' || !assetId.test(request.project)) {
		throw new Error('The browser Tracktion project handle is invalid');
	}
	const { name, ...native } = request;
	if (name !== undefined && (typeof name !== 'string' || name.trim().length === 0 || name.length > 128)) {
		throw new Error('The browser Tracktion project name is invalid');
	}
	let next: WorkingProject = {
		id: request.project, directory: crypto.randomUUID().replaceAll('-', ''), generation: 0,
		name: name?.trim() ?? 'Untitled project', savedMedia: [],
	};
	try {
		if (request.kind === 'open') next = await restoreTracktionProject(runtime.FS, next);
		const legacy = request.kind === 'openLegacyArchive' || request.kind === 'openPlaybackArchive';
		const virtualMedia = mediaFiles.forArchive(runtime, message.id, message.media, next.directory);
		if (legacy) await stageWebLegacyTracktionProject(runtime.FS, next, message.input, request.projection, signal, virtualMedia);
		signal?.throwIfAborted();
		const nativeRequest = legacy ? { kind: 'open', project: next.directory,
			...(virtualMedia?.sourceIds.size && !message.renderInput && { streamedMedia: true }) } : { ...native, project: next.directory };
		const reply = await submit(runtime, { ...message, request: nativeRequest });
		if (!reply.error) {
			stopAudio();
			const previous = activeProject;
			activeProject = next;
			if (previous) discardWorkingProject(runtime.FS, previous);
			// Playback preparation starts on demand. Until then, edits can apply
			// without rebuilding a playback graph for each change.
			const observed = await submit(runtime, { id: message.id, request: { kind: 'transportStatus' } }).catch(() => undefined);
			if (observed && !observed.error) return { ...reply, transport: observed.value as TracktionTransportObservation };
		}
		return reply;
	} finally {
		if (activeProject !== next) discardWorkingProject(runtime.FS, next);
	}
}

async function run(message: CommandMessage, signal?: AbortSignal): Promise<WorkerReply> {
	const { request, input } = message;
	await ready;
	signal?.throwIfAborted();
	if (failed) throw failed;
	const runtime = scope.Module as WasmRuntime;
	const archive = request.kind === 'archive' || request.kind === 'openArchive';
	const importing = request.kind === 'import' || request.kind === 'importFile' || request.kind === 'openArchive';
	const exporting = request.kind === 'render' || request.kind === 'renderPcm' || request.kind === 'archive';
	let path: string | undefined;
	try {
		if (request.kind === 'create' || request.kind === 'open' || request.kind === 'openLegacyArchive' || request.kind === 'openPlaybackArchive') {
			return await openProject(runtime, message, signal);
		}
		if (request.kind === 'renderPcmFile') {
			if (!request.asset || !assetId.test(request.asset)) throw new Error('The Tracktion asset handle is invalid');
			const { maximumBytes, ...native } = request;
			return await renderOutput.render(runtime, request.asset, { maximumBytes, handle: message.renderFile, requireStorage: message.requireRenderStorage },
				() => submit(runtime, { ...message, request: native }));
		}
		if (request.kind === 'renderPcmStream') {
			if (!message.pcmStream) throw new Error('Tracktion requires a PCM stream destination.');
			return await renderPcmStream.run(message.id, message.pcmStream, () => submit(runtime, message));
		}
		if (importing || exporting) {
			if (!request.asset || !assetId.test(request.asset)) throw new Error('The Tracktion asset handle is invalid');
			const directory = importing ? '/exchange/input' : '/exchange/output';
			path = `${directory}/${request.asset}${archive ? '.zip' : '.wav'}`;
			runtime.FS.mkdirTree(directory);
			if (importing) {
				if (!(input instanceof ArrayBuffer)) throw new Error('The Tracktion import did not contain a file');
				requireTracktionWebUpload(input.byteLength, archive ? 'ZIP' : 'WAV');
				runtime.FS.writeFile(path, new Uint8Array(input));
			}
		}
		if (request.kind === 'openArchive') return await openProject(runtime, message);
		if (request.kind === 'stop' || request.kind === 'seek' || request.kind === 'play' || request.kind === 'playSelection' || request.kind === 'close'
			|| request.kind === 'startRecording' || request.kind === 'finishRecording') {
			const transportReply = await runTransport(runtime, message);
			if (request.kind !== 'close' || transportReply.error) return transportReply;
			if (activeProject) discardWorkingProject(runtime.FS, activeProject);
			activeProject = undefined;
			// Wasm memory keeps its high-water size until its worker is released.
			return !hasClipboard && runtime.HEAPU8.byteLength > initialMemoryBytes
				? { ...transportReply, releaseEngine: true } : transportReply;
		}
		const reply = await submit(runtime, message);
		if (reply.error) return reply;
		if (request.kind === 'copyRange' || request.kind === 'cutRange') hasClipboard = true;
		if (request.kind === 'save' && activeProject) {
			const { mediaNames, ...value } = reply.value as TracktionEditResult & Readonly<{ mediaNames?: unknown }>;
			if (!Array.isArray(mediaNames) || !mediaNames.every((name): name is string => typeof name === 'string')) {
				throw new Error('Tracktion did not return the media list for the saved Edit');
			}
			try {
				activeProject = await publishTracktionProject(runtime.FS, activeProject, mediaNames);
			} catch (error) {
				if (error && typeof error === 'object' && 'name' in error && error.name === 'QuotaExceededError') {
					return { error: error.name };
				}
				throw error;
			}
			return { ...reply, value };
		}
		if (!exporting || !path) return reply;
		// WASMFS normally returns a dedicated JavaScript buffer ready for transfer.
		const bytes = runtime.FS.readFile(path);
		const output = bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
			? bytes.buffer : Uint8Array.from(bytes).buffer;
		return { ...reply, output };
	} finally {
		completion = undefined;
		if (path && runtime.FS.findObject(path)) runtime.FS.unlink(path);
	}
}

scope.onmessage = ({ data }) => {
	if ('cancelPlaybackArchive' in data) {
		playbackArchives.get(data.cancelPlaybackArchive)?.abort();
		return;
	}
	const staged = data.request.kind === 'openPlaybackArchive' ? new AbortController() : undefined;
	if (staged) playbackArchives.set(data.id, staged);
	queue = queue.then(async () => {
		const reply = await run(data, staged?.signal);
		scope.postMessage({ id: data.id, ...reply }, reply.output ? [reply.output] : []);
	}).catch((error: unknown) => {
		scope.postMessage({ id: data.id, ...hostError(error) });
	}).finally(() => { if (staged) playbackArchives.delete(data.id); });
};
scope.importScripts(core);

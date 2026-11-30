/* SPDX-License-Identifier: AGPL-3.0-only */

import { randomBytes } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rm, statfs } from 'node:fs/promises';
import { join } from 'node:path';

import { readClosedDomainRecord } from '../src/common/foundation/closed-domain-value.ts';
import type { ScapeArchiveByteSource } from '../src/common/scape/archive-byte-source.ts';
import {
	isTracktionCutPreviewTrack, isTracktionFileRenderRange, isTracktionPreparedSpeedRender, isTracktionSnapshotRenderRange,
	tracktionRenderFrameCount, tracktionRenderPcmBytes,
	type TracktionRenderFile, type TracktionSnapshotRenderRange,
} from '../src/soundscaper/tracktion-snapshot-render-contract.ts';
import { createTracktionArchiveUploads } from './tracktion-archive-uploads.ts';
import { stageTracktionLegacyDirectory } from './tracktion-legacy-project.ts';
import type { TracktionCommand, TracktionReply } from './tracktion-peer-contract.ts';
import { registerTracktionArchiveIpc, type TracktionIpcScope } from './tracktion-project-ipc.ts';
import { createTracktionRenderFiles } from './tracktion-render-files.ts';

export const tracktionRenderArchiveChannels = {
	begin: 'soundscaper-tracktion:render-archive:begin',
	write: 'soundscaper-tracktion:render-archive:write',
	finish: 'soundscaper-tracktion:render-archive:finish',
	abort: 'soundscaper-tracktion:render-archive:abort',
} as const;
export const tracktionRenderFileChannels = {
	read: 'soundscaper-tracktion:render-file:read',
	release: 'soundscaper-tracktion:render-file:release',
} as const;

type RenderRange = TracktionSnapshotRenderRange & { readonly stream: boolean; readonly channelCount: number; readonly pcm: boolean; readonly midiSource: boolean; readonly spectrogram: boolean };
type RenderResult = ArrayBuffer | TracktionRenderFile;

interface Peer {
	request<Command extends TracktionCommand>(command: Command): Promise<TracktionReply<Command>>;
	close(): Promise<void>;
}

interface RenderPorts {
	readonly scratchRoot: string;
	startPeer(location: Readonly<{ mode: 'open'; projectDirectory: string; exchangeDirectory: string; stateDirectory: string; allowSavedEffectState: boolean }>): Promise<Peer>;
}

export function registerTracktionSnapshotRenderIpc(ports: RenderPorts, scope: Pick<TracktionIpcScope, 'handle' | 'documentFor'>) {
	const archives = createTracktionArchiveUploads<RenderRange, RenderResult>(ports.scratchRoot, 'render');
	const files = createTracktionRenderFiles();
	const sources = createTracktionRenderFiles();
	// The editor can analyze two clips in parallel while a delivery owns its file.
	const spectrograms = [createTracktionRenderFiles(), createTracktionRenderFiles()];
	const renderFiles = [files, sources, ...spectrograms];
	const fileFor = (owner: object, id: unknown) => renderFiles.find(registry => registry.owns(owner, id)) ?? files;
	registerTracktionArchiveIpc(scope, tracktionRenderArchiveChannels, archives, readAdmission, (event) => {
		const owner = scope.documentFor(event);
		return (source, range, signal) => renderSnapshot(ports, source, range, signal, (path, maximumBytes, cleanup) => {
			const outputs = range.spectrogram ? spectrograms.find(registry => registry.canPublish(owner)) : range.midiSource ? sources : files;
			if (!outputs) throw new Error('The Tracktion spectrogram render document cannot receive another file.');
			return outputs.publish(owner, path, maximumBytes, cleanup);
		});
	});
	scope.handle(tracktionRenderFileChannels.read, (event, request) => {
		const owner = scope.documentFor(event);
		const { id } = readClosedDomainRecord(request, 'Tracktion render read', ['id', 'offset', 'length']);
		return fileFor(owner, id).read(owner, request);
	});
	scope.handle(tracktionRenderFileChannels.release, (event, id) => {
		const owner = scope.documentFor(event);
		return fileFor(owner, id).release(owner, id);
	});
	return {
		async dispose(): Promise<void> { await Promise.all([archives.dispose(), ...renderFiles.map(registry => registry.dispose())]); },
		async revokeOwner(owner: object): Promise<void> { await Promise.all([archives.revokeOwner(owner), ...renderFiles.map(registry => registry.revokeOwner(owner))]); },
	};
}

function readAdmission(input: unknown) {
	const required = ['maximumBytes', 'start', 'end'];
	const { maximumBytes, start, end, cutPreview, clipInput, stream, playbackRate, includeTrackPan, pcm, midiSource, spectrogram, channelCount = 2 } = readClosedDomainRecord(input, 'Tracktion snapshot render',
		[...required, 'cutPreview', 'clipInput', 'stream', 'playbackRate', 'channelCount', 'includeTrackPan', 'pcm', 'midiSource', 'spectrogram'], required);
	const valid = stream === true ? isTracktionFileRenderRange : isTracktionSnapshotRenderRange;
	if ((stream !== undefined && typeof stream !== 'boolean') || typeof start !== 'number' || typeof end !== 'number'
		|| typeof channelCount !== 'number' || !valid(start, end, channelCount)) {
		throw new TypeError('The Tracktion snapshot render range is invalid.');
	}
	if (cutPreview !== undefined && clipInput !== undefined) throw new TypeError('A Tracktion cut preview cannot specify clip input bounds.');
	if (includeTrackPan !== undefined && includeTrackPan !== false) throw new TypeError('The Tracktion render pan projection is invalid.');
	if (pcm !== undefined && pcm !== true) throw new TypeError('The Tracktion render PCM upload mode is invalid.');
	if (midiSource !== undefined && (midiSource !== true || pcm !== true || stream !== true || start !== 0 || channelCount !== 2
		|| clipInput !== undefined || cutPreview !== undefined || playbackRate !== undefined || includeTrackPan !== undefined)) {
		throw new TypeError('The Tracktion MIDI source render request is invalid.');
	}
	if (spectrogram !== undefined && (spectrogram !== true || stream !== true || midiSource !== undefined || clipInput !== undefined
		|| cutPreview !== undefined || playbackRate !== undefined || includeTrackPan !== undefined)) {
		throw new TypeError('The Tracktion spectrogram render request is invalid.');
	}
	if (playbackRate !== undefined && (start !== 0 || stream || cutPreview !== undefined || clipInput !== undefined
		|| !isTracktionPreparedSpeedRender(end, playbackRate)
		|| !isTracktionSnapshotRenderRange(0, Math.round(end / playbackRate), channelCount))) {
		throw new TypeError('The Tracktion render playback rate or range is invalid.');
	}
	const context: RenderRange = { start, end, channelCount, stream: stream === true, pcm: pcm === true, midiSource: midiSource === true, spectrogram: spectrogram === true,
		...(includeTrackPan === false && { includeTrackPan }),
		...(playbackRate !== undefined && { playbackRate }),
		...(cutPreview !== undefined && { cutPreview: readCutPreview(cutPreview, start, end) }),
		...(clipInput !== undefined && { clipInput: readClipInput(clipInput, start, end) }) };
	return { maximumBytes, context };
}

function readClipInput(value: unknown, from: number, until: number) {
	const { end, isolateStart } = readClosedDomainRecord(value, 'Tracktion render clip input', ['end', 'isolateStart']);
	if (typeof end !== 'number' || !Number.isSafeInteger(end) || end <= from || end > until || typeof isolateStart !== 'boolean') {
		throw new TypeError('The Tracktion render clip range is invalid.');
	}
	return { end, isolateStart };
}

function readCutPreview(value: unknown, from: number, until: number) {
	const { trackId, start, end } = readClosedDomainRecord(value, 'Tracktion cut preview', ['trackId', 'start', 'end']);
	if (!isTracktionCutPreviewTrack(trackId) || typeof start !== 'number' || typeof end !== 'number'
		|| !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < from || start > until || end <= start) {
		throw new TypeError('The Tracktion cut preview request is invalid.');
	}
	return { trackId, start, end };
}

async function renderSnapshot(ports: RenderPorts, archive: ScapeArchiveByteSource, range: RenderRange, signal: AbortSignal,
	publish: (path: string, maximumBytes: number, cleanup: () => Promise<void>) => Promise<TracktionRenderFile>): Promise<RenderResult> {
	await mkdir(ports.scratchRoot, { recursive: true, mode: 0o700 });
	signal.throwIfAborted();
	const scratch = await mkdtemp(join(ports.scratchRoot, 'render-'));
	const cleanup = () => rm(scratch, { recursive: true, force: true });
	let retained = false;
	try {
		const projectDirectory = join(scratch, 'project');
		const exchangeDirectory = join(scratch, 'exchange');
		const { start, end, cutPreview, clipInput, stream, playbackRate, includeTrackPan, pcm } = range;
		const maximumBytes = tracktionRenderPcmBytes(0, tracktionRenderFrameCount(range), range.channelCount) + 4096;
		const staged = await stageTracktionLegacyDirectory(projectDirectory, archive, signal, undefined,
			{ timelineOnly: true, renderNativePlugins: !pcm, desktopHosted: true, includeTrackPan, ...(cutPreview && { previewTrackId: cutPreview.trackId }) }, pcm);
		if (staged.channelCount !== range.channelCount) throw new Error('The Tracktion render channel count disagrees with the staged project.');
		await Promise.all(['input', 'output'].map((name) => mkdir(join(exchangeDirectory, name), { recursive: true, mode: 0o700 })));
		if (stream) {
			const disk = await statfs(exchangeDirectory, { bigint: true });
			if (disk.bavail * disk.bsize < BigInt(maximumBytes)) throw new Error('Not enough space for the Tracktion render file.');
		}
		signal.throwIfAborted();
		const asset = randomBytes(16).toString('hex');
		const peer = await ports.startPeer({ mode: 'open', projectDirectory, exchangeDirectory, stateDirectory: join(scratch, 'state'), allowSavedEffectState: !pcm });
		const cancel = () => { void peer.close().catch(console.error); };
		signal.addEventListener('abort', cancel, { once: true });
		try {
			signal.throwIfAborted();
			const revision = cutPreview ? (await peer.request({ kind: 'deleteRange', revision: 0, mode: 'allTracks', trackId: null,
				start: cutPreview.start, end: cutPreview.end })).revision : 0;
			signal.throwIfAborted();
			await peer.request({ kind: stream ? 'renderPcmFile' : 'renderPcm', revision, asset, start, end,
				...(clipInput && { clipInput }), ...(playbackRate !== undefined && { playbackRate }) });
		} finally {
			signal.removeEventListener('abort', cancel);
			await peer.close();
		}
		signal.throwIfAborted();
		const path = join(exchangeDirectory, 'output', `${asset}.wav`);
		const file = await lstat(path);
		if (!file.isFile() || file.size > maximumBytes) throw new Error('The Tracktion render returned an invalid WAV file.');
		if (stream) {
			const published = await publish(path, maximumBytes, cleanup);
			retained = true;
			return published;
		}
		return Uint8Array.from(await readFile(path, { signal })).buffer;
	} finally { if (!retained) await cleanup(); }
}

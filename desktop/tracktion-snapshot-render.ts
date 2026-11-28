/* SPDX-License-Identifier: AGPL-3.0-only */

import { randomBytes } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { readClosedDomainRecord } from '../src/common/foundation/closed-domain-value.ts';
import {
	isTracktionCutPreviewTrack, isTracktionSnapshotRenderRange, tracktionSnapshotArchiveBytes, tracktionSnapshotPcmBytes,
	type TracktionSnapshotRenderRange,
} from '../src/soundscaper/tracktion-snapshot-render-contract.ts';
import { stageTracktionLegacyDirectory } from './tracktion-legacy-project.ts';
import type { TracktionCommand, TracktionReply } from './tracktion-peer-contract.ts';

export const TRACKTION_RENDER_SNAPSHOT = 'soundscaper-tracktion:render-snapshot';
export const TRACKTION_CANCEL_SNAPSHOT_RENDER = 'soundscaper-tracktion:cancel-snapshot-render';

interface Peer {
	request<Command extends TracktionCommand>(command: Command): Promise<TracktionReply<Command>>;
	close(): Promise<void>;
}

interface RenderPorts {
	readonly scratchRoot: string;
	startPeer(location: Readonly<{ mode: 'open'; projectDirectory: string; exchangeDirectory: string; stateDirectory: string }>): Promise<Peer>;
}

export function createTracktionSnapshotRenderService(ports: RenderPorts) {
	const active = new Map<string, { controller: AbortController; result: Promise<ArrayBuffer> }>();
	let disposed = false;

	async function render(input: unknown): Promise<ArrayBuffer> {
		const required = ['id', 'archive', 'start', 'end'];
		const { id, archive, start, end, cutPreview } = readClosedDomainRecord(input, 'Tracktion snapshot render',
			[...required, 'cutPreview'], required);
		if (disposed || !isHandle(id) || active.has(id) || !(archive instanceof ArrayBuffer)
			|| archive.byteLength === 0 || archive.byteLength > tracktionSnapshotArchiveBytes
			|| typeof start !== 'number' || typeof end !== 'number' || !isTracktionSnapshotRenderRange(start, end)) {
			throw new TypeError('The Tracktion snapshot render request is invalid.');
		}
		const range = cutPreview === undefined ? { start, end } : { start, end, cutPreview: readCutPreview(cutPreview, start, end) };
		const controller = new AbortController();
		const result = renderSnapshot(ports, archive, range, controller.signal);
		active.set(id, { controller, result });
		try { return await result; }
		finally { active.delete(id); }
	}

	function cancel(id: unknown): void {
		if (!isHandle(id)) throw new TypeError('The Tracktion snapshot render handle is invalid.');
		active.get(id)?.controller.abort();
	}

	async function dispose(): Promise<void> {
		disposed = true;
		const operations = [...active.values()];
		for (const { controller } of operations) controller.abort();
		await Promise.allSettled(operations.map(({ result }) => result));
	}

	return { render, cancel, dispose };
}

function isHandle(value: unknown): value is string {
	return typeof value === 'string' && /^[a-f0-9]{32}$/u.test(value);
}

function readCutPreview(value: unknown, from: number, until: number) {
	const { trackId, start, end } = readClosedDomainRecord(value, 'Tracktion cut preview', ['trackId', 'start', 'end']);
	if (!isTracktionCutPreviewTrack(trackId) || typeof start !== 'number' || typeof end !== 'number'
		|| !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < from || start > until || end <= start) {
		throw new TypeError('The Tracktion cut preview request is invalid.');
	}
	return { trackId, start, end };
}

async function renderSnapshot(ports: RenderPorts, archive: ArrayBuffer, range: TracktionSnapshotRenderRange, signal: AbortSignal): Promise<ArrayBuffer> {
	await mkdir(ports.scratchRoot, { recursive: true, mode: 0o700 });
	signal.throwIfAborted();
	const scratch = await mkdtemp(join(ports.scratchRoot, 'render-'));
	try {
		const projectDirectory = join(scratch, 'project');
		const exchangeDirectory = join(scratch, 'exchange');
		const { start, end, cutPreview } = range;
		await stageTracktionLegacyDirectory(projectDirectory, new Blob([archive]), signal, tracktionSnapshotPcmBytes,
			{ timelineOnly: true, ...(cutPreview && { previewTrackId: cutPreview.trackId }) });
		await Promise.all(['input', 'output'].map((name) => mkdir(join(exchangeDirectory, name), { recursive: true, mode: 0o700 })));
		signal.throwIfAborted();
		const peer = await ports.startPeer({ mode: 'open', projectDirectory, exchangeDirectory, stateDirectory: join(scratch, 'state') });
		const cancel = () => { void peer.close().catch(console.error); };
		signal.addEventListener('abort', cancel, { once: true });
		try {
			signal.throwIfAborted();
			const asset = randomBytes(16).toString('hex');
			const revision = cutPreview ? (await peer.request({ kind: 'deleteRange', revision: 0, mode: 'allTracks', trackId: null,
				start: cutPreview.start, end: cutPreview.end })).revision : 0;
			signal.throwIfAborted();
			await peer.request({ kind: 'renderPcm', revision, asset, start, end });
			signal.throwIfAborted();
			const path = join(exchangeDirectory, 'output', `${asset}.wav`);
			const file = await lstat(path);
			if (!file.isFile() || file.size > tracktionSnapshotPcmBytes + 4096) throw new Error('The Tracktion render returned an invalid WAV file.');
			const bytes = await readFile(path, { signal });
			return Uint8Array.from(bytes).buffer;
		} finally {
			signal.removeEventListener('abort', cancel);
			await peer.close();
		}
	} finally { await rm(scratch, { recursive: true, force: true }); }
}

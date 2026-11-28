/* SPDX-License-Identifier: AGPL-3.0-only */

import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { readClosedDomainRecord } from '../src/common/foundation/closed-domain-value.ts';
import { TRACKTION_MAX_INPUT_SAMPLES, type TracktionLiveInput } from '../src/soundscaper/tracktion-live-input-contract.ts';
import type { TracktionAudioPreferences } from './tracktion-audio-preferences.ts';
import { requireCaptureInteger } from './tracktion-live-input-wire.ts';
import { TracktionRejectedCommand, type TracktionCommand, type TracktionReply } from './tracktion-peer-contract.ts';

export const tracktionLiveInputChannels = {
	open: 'soundscaper-tracktion:open-capture',
	read: 'soundscaper-tracktion:read-capture',
	close: 'soundscaper-tracktion:close-capture',
} as const;

interface Peer {
	request<Command extends TracktionCommand>(command: Command): Promise<TracktionReply<Command>>;
	close(): Promise<void>;
}

interface LiveInputPorts {
	readonly scratchRoot: string;
	readonly preferences: TracktionAudioPreferences;
	startPeer(launch: Readonly<{ mode: 'create'; sampleRate: number; projectDirectory: string; stateDirectory: string; exchangeDirectory: string }>): Promise<Peer>;
}

export function createTracktionLiveInputService(ports: LiveInputPorts) {
	let active: { id: string; peer: Peer; scratch: string; channelCount: number; frame: number } | undefined;
	let opening: Promise<TracktionLiveInput> | undefined;
	let retiring: Promise<void> | undefined;
	let disposed = false;

	async function open(value: unknown): Promise<TracktionLiveInput> {
		const request = readClosedDomainRecord(value, 'Tracktion capture request', ['id', 'channelCount', 'sampleRate']);
		const id = captureId(request.id);
		const channelCount = requireCaptureInteger(request.channelCount, 1, 32);
		const sampleRate = requireCaptureInteger(request.sampleRate, 8000, 192000);
		if (disposed || opening || active) throw new Error('The Tracktion capture device is already in use.');
		const started = opening = Promise.resolve(retiring).then(() => openInput(ports, sampleRate, channelCount)).then(async (session) => {
			if (disposed) {
				await retireInput(session);
				throw new Error('The Tracktion capture window closed.');
			}
			active = { id, peer: session.peer, scratch: session.scratch, channelCount: session.input.channelCount, frame: 0 };
			return session.input;
		});
		try { return await started; }
		finally { if (opening === started) opening = undefined; }
	}

	async function read(value: unknown) {
		const request = readClosedDomainRecord(value, 'Tracktion capture read', ['id', 'frames']);
		const id = captureId(request.id);
		const session = active;
		if (!session || session.id !== id) throw new Error('The Tracktion capture input expired.');
		const frames = requireCaptureInteger(request.frames, 1, Math.floor(TRACKTION_MAX_INPUT_SAMPLES / session.channelCount));
		const block = await session.peer.request({ kind: 'readCapture', frames });
		if (active !== session) throw new Error('The Tracktion capture input expired.');
		const data = Buffer.from(block.pcm, 'base64');
		if (block.frame !== session.frame || data.byteLength !== block.frames * session.channelCount * Float32Array.BYTES_PER_ELEMENT) {
			throw new Error('Tracktion returned a discontinuous input packet.');
		}
		session.frame += block.frames;
		return { frame: block.frame, frames: block.frames, ended: block.ended, data: Uint8Array.from(data).buffer };
	}

	async function close(value: unknown): Promise<void> {
		const id = captureId(value);
		if (!active || active.id !== id) return;
		const session = active;
		active = undefined;
		const closing = retiring = retireInput(session);
		try { await closing; }
		finally { if (retiring === closing) retiring = undefined; }
	}

	async function dispose(): Promise<void> {
		disposed = true;
		await opening?.catch(() => undefined);
		if (active) await close(active.id);
		await retiring;
	}

	return { open, read, close, dispose };
}

async function openInput(ports: LiveInputPorts, sampleRate: number, channelCount: number) {
	await mkdir(ports.scratchRoot, { recursive: true, mode: 0o700 });
	const scratch = await mkdtemp(join(ports.scratchRoot, 'capture-'));
	let peer: Peer | undefined;
	try {
		peer = await ports.startPeer({ mode: 'create', sampleRate, projectDirectory: join(scratch, 'project'),
			stateDirectory: join(scratch, 'state'), exchangeDirectory: join(scratch, 'exchange') });
		const preference = await ports.preferences.read();
		if (preference) await peer.request({ kind: 'useAudioProfile', ...preference, sampleRate });
		const input = await peer.request({ kind: 'openCapture', channelCount }).catch(async (error: unknown) => {
			if (!peer || preference || process.platform !== 'linux' || !(error instanceof TracktionRejectedCommand)) throw error;
			const host = (await peer.request({ kind: 'audioHosts' })).hosts.find(({ name }) => name === 'PipeWire');
			if (!host) throw error;
			await peer.request({ kind: 'useAudioProfile', hostId: host.id, inputId: '', outputId: '', sampleRate,
				inputChannel: 0, outputChannel: 0, blockSize: 256 });
			return await peer.request({ kind: 'openCapture', channelCount });
		});
		return { input, peer, scratch };
	} catch (error) {
		try { await peer?.close(); }
		finally { await rm(scratch, { recursive: true, force: true }); }
		throw error;
	}
}

function captureId(value: unknown): string {
	if (typeof value !== 'string' || !/^[a-f0-9]{32}$/u.test(value)) throw new TypeError('The Tracktion capture handle is invalid.');
	return value;
}

async function retireInput({ peer, scratch }: Readonly<{ peer: Peer; scratch: string }>): Promise<void> {
	try { await peer.close(); }
	finally { await rm(scratch, { recursive: true, force: true }); }
}

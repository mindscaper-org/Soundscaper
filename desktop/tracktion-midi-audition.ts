/* SPDX-License-Identifier: AGPL-3.0-only */

import { randomBytes } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { readTracktionMidiAudition, tracktionMidiAuditionChannel, tracktionMidiAuditionDuration,
	type TracktionMidiAuditionCommand } from '../src/soundscaper/tracktion-midi-audition-contract.ts';
import type { TracktionIpcScope } from './tracktion-project-ipc.ts';

interface Peer {
	request(command: TracktionMidiAuditionCommand): Promise<null>;
	close(): Promise<void>;
	readonly completion: Promise<void>;
}

interface AuditionPorts {
	readonly scratchRoot: string;
	startPeer(location: Readonly<{ mode: 'create'; projectDirectory: string; exchangeDirectory: string; stateDirectory: string; sampleRate: number }>): Promise<Peer>;
}

interface Audition {
	readonly owner: object;
	readonly opened: Promise<Readonly<{ root: string; output: string; peer: Peer }>>;
	rendering: boolean;
	retired?: Promise<void>;
}

export function registerTracktionMidiAudition(ports: AuditionPorts, scope: Pick<TracktionIpcScope, 'handle' | 'documentFor'>) {
	let active: Audition | undefined;

	function retire(audition: Audition) {
		if (active === audition) active = undefined;
		return audition.retired ??= audition.opened.then(async ({ peer, root }) => {
			try { await peer.close(); }
			finally { await rm(root, { recursive: true, force: true }); }
		}, () => undefined);
	}

	scope.handle(tracktionMidiAuditionChannel, async (event, input: unknown) => {
		const owner = scope.documentFor(event);
		const request = input === null ? null : readTracktionMidiAudition(input);
		if (active && active.owner !== owner) throw new Error('The Tracktion piano audition owner has changed.');
		if (!active) {
			const audition: Audition = { owner, opened: openPeer(ports), rendering: false };
			active = audition;
			void audition.opened.then(({ peer }) => peer.completion).finally(() => retire(audition)).catch(() => undefined);
		}
		const audition = active;
		if (!request) { await audition.opened; return null; }
		if (audition.rendering) throw new Error('Tracktion is already rendering a piano audition.');
		audition.rendering = true;
		try {
			const { output, peer } = await audition.opened;
			if (active !== audition) throw new Error('The Tracktion piano audition expired.');
			const asset = randomBytes(16).toString('hex');
			const path = join(output, `${asset}.wav`);
			try {
				await peer.request({ kind: 'renderMidiAudition', ...request, asset });
				const file = await lstat(path);
				const pcmBytes = Math.round(request.sampleRate * tracktionMidiAuditionDuration) * 8;
				if (!file.isFile() || file.size < pcmBytes || file.size > pcmBytes + 4096) throw new Error('Invalid Tracktion piano audition output.');
				const bytes = await readFile(path);
				if (active !== audition) throw new Error('The Tracktion piano audition expired.');
				return Uint8Array.from(bytes).buffer;
			} finally { await rm(path, { force: true }); }
		} finally { audition.rendering = false; }
	});

	return {
		async revokeOwner(owner: object) { if (active?.owner === owner) await retire(active); },
		async dispose() { if (active) await retire(active); },
	};
}

async function openPeer(ports: AuditionPorts) {
	await mkdir(ports.scratchRoot, { recursive: true, mode: 0o700 });
	const root = await mkdtemp(join(ports.scratchRoot, 'midi-audition-'));
	const exchangeDirectory = join(root, 'exchange');
	const output = join(exchangeDirectory, 'output');
	try {
		await mkdir(output, { recursive: true, mode: 0o700 });
		const peer = await ports.startPeer({ mode: 'create', sampleRate: 48_000, exchangeDirectory,
			projectDirectory: join(root, 'project'), stateDirectory: join(root, 'state') });
		return { root, output, peer };
	} catch (error) {
		await rm(root, { recursive: true, force: true });
		throw error;
	}
}

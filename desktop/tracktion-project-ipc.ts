/* SPDX-License-Identifier: AGPL-3.0-only */

import { readClosedDomainRecord } from '../src/common/foundation/closed-domain-value.ts';
import { isTracktionPlaybackRate } from '../src/soundscaper/tracktion-edit-projection.ts';
import type { TracktionOpenedProject } from '../src/soundscaper/tracktion-project-contract.ts';
import type { createTracktionArchiveUploads, TracktionArchiveConsumer } from './tracktion-archive-uploads.ts';
import type { TracktionProjectService } from './tracktion-project-service.ts';

export const TRACKTION_PROJECT_REQUEST = 'soundscaper-tracktion:project-request';
export const TRACKTION_PROJECT_LOST = 'soundscaper-tracktion:project-lost';
export const tracktionPlaybackArchiveChannels = {
	begin: 'soundscaper-tracktion:playback-archive:begin',
	write: 'soundscaper-tracktion:playback-archive:write',
	finish: 'soundscaper-tracktion:playback-archive:finish',
	abort: 'soundscaper-tracktion:playback-archive:abort',
} as const;

export interface TracktionIpcScope {
	readonly handle: (channel: string, listener: (event: unknown, value: unknown) => unknown) => void;
	readonly documentFor: (event: unknown) => object;
	readonly ownerFor: (event: unknown) => object;
}

type ArchiveChannels = Readonly<Record<'begin' | 'write' | 'finish' | 'abort', string>>;
type ArchiveAdmission<Context> = Readonly<{ maximumBytes: unknown; context: Context }>;
type ArchiveUploads<Context, Result> = ReturnType<typeof createTracktionArchiveUploads<Context, Result>>;

/** Use the shell's current-window and main-document IPC handler. */
export function registerTracktionProjectIpc(options: TracktionIpcScope & {
	readonly service: TracktionProjectService;
	readonly archives: ArchiveUploads<number, TracktionOpenedProject>;
}) {
	const { handle, ownerFor, service, archives } = options;
	handle(TRACKTION_PROJECT_REQUEST, (event, value) => service.request(ownerFor(event), value));
	registerTracktionArchiveIpc(options, tracktionPlaybackArchiveChannels, archives, (value) => {
		const { maximumBytes, playbackRate } = readClosedDomainRecord(value, 'Tracktion playback archive admission', ['maximumBytes', 'playbackRate']);
		if (!isTracktionPlaybackRate(playbackRate)) throw new RangeError('The Tracktion playback rate is out of range.');
		return { maximumBytes, context: playbackRate };
	}, (event) => (source, playbackRate, signal) => service.openPlayback(ownerFor(event), source, playbackRate, signal));
}

export function registerTracktionArchiveIpc<Context, Result>(scope: Pick<TracktionIpcScope, 'handle' | 'documentFor'>,
	channels: ArchiveChannels, archives: ArchiveUploads<Context, Result>,
	admit: (request: unknown) => ArchiveAdmission<Context>, consumerFor: (event: unknown) => TracktionArchiveConsumer<Context, Result>): void {
	const { handle, documentFor } = scope;
	handle(channels.begin, (event, request) => {
		const { maximumBytes, context } = admit(request);
		return archives.begin(documentFor(event), maximumBytes, context);
	});
	handle(channels.write, (event, value) => {
		const { writeId, offset, bytes } = readClosedDomainRecord(value, 'Tracktion archive chunk', ['writeId', 'offset', 'bytes']);
		return archives.write(documentFor(event), writeId, offset, bytes);
	});
	handle(channels.finish, (event, id) => archives.finish(documentFor(event), id, consumerFor(event)));
	handle(channels.abort, (event, id) => archives.abort(documentFor(event), id));
}

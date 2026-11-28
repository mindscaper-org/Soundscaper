/* SPDX-License-Identifier: AGPL-3.0-only */

import { readClosedDomainRecord } from '../src/common/foundation/closed-domain-value.ts';
import type { createTracktionPlaybackArchives } from './tracktion-playback-archives.ts';
import type { TracktionProjectService } from './tracktion-project-service.ts';

export const TRACKTION_PROJECT_REQUEST = 'soundscaper-tracktion:project-request';
export const TRACKTION_PROJECT_LOST = 'soundscaper-tracktion:project-lost';
export const tracktionPlaybackArchiveChannels = {
	begin: 'soundscaper-tracktion:playback-archive:begin',
	write: 'soundscaper-tracktion:playback-archive:write',
	finish: 'soundscaper-tracktion:playback-archive:finish',
	abort: 'soundscaper-tracktion:playback-archive:abort',
} as const;

/** Use the shell's current-window and main-document IPC handler. */
export function registerTracktionProjectIpc(options: {
	readonly handle: (channel: string, listener: (event: unknown, value: unknown) => unknown) => void;
	readonly ownerFor: (event: unknown) => object;
	readonly documentFor: (event: unknown) => object;
	readonly service: TracktionProjectService;
	readonly archives: ReturnType<typeof createTracktionPlaybackArchives>;
}) {
	const { handle, ownerFor, documentFor, service, archives } = options;
	handle(TRACKTION_PROJECT_REQUEST, (event, value) => service.request(ownerFor(event), value));
	handle(tracktionPlaybackArchiveChannels.begin, (event, value) => {
		const { maximumBytes, playbackRate } = readClosedDomainRecord(value, 'Tracktion playback archive admission', ['maximumBytes', 'playbackRate']);
		return archives.begin(documentFor(event), maximumBytes, playbackRate);
	});
	handle(tracktionPlaybackArchiveChannels.write, (event, value) => {
		const { writeId, offset, bytes } = readClosedDomainRecord(value, 'Tracktion playback archive chunk', ['writeId', 'offset', 'bytes']);
		return archives.write(documentFor(event), writeId, offset, bytes);
	});
	handle(tracktionPlaybackArchiveChannels.finish, (event, id) => archives.finish(documentFor(event), id,
		(source, playbackRate, signal) => service.openPlayback(ownerFor(event), source, playbackRate, signal)));
	handle(tracktionPlaybackArchiveChannels.abort, (event, id) => archives.abort(documentFor(event), id));
}

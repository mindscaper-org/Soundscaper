/* SPDX-License-Identifier: AGPL-3.0-only */

// WasmFS stores the active and candidate Edits in the existing 512 MiB heap.
// Keep both sets of media within half that heap and reserve the rest for Tracktion.
export const tracktionWebPlaybackMediaBytes = 128 * 1024 * 1024;
export const tracktionWebPlaybackArchiveBytes = 129 * 1024 * 1024;
export const tracktionWebPlaybackCapacityCode = 'tracktion-playback-capacity';
export const TRACKTION_PLAYBACK_PCM_MIME = 'application/vnd.soundscaper.tracktion-playback-pcm';

export class TracktionWebPlaybackCapacityError extends RangeError {
	constructor() { super('The project exceeds the browser Tracktion playback capacity.'); }
}

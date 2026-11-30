/* SPDX-License-Identifier: AGPL-3.0-only */

import { PLAY_AT_SPEED_MAXIMUM_RATE, PLAY_AT_SPEED_MINIMUM_RATE } from '../common/editor/engine/buffer-math.ts';
import { readClosedDomainRecord } from '../common/foundation/closed-domain-value.ts';
import { isTracktionCutPreviewTrack } from './tracktion-snapshot-render-contract.ts';

export interface TracktionEditProjection {
	readonly previewTrackId?: string;
	readonly includeTrackPan?: false;
	readonly playbackRate?: number;
	readonly timelineOnly?: boolean;
	/** Desktop playback and export snapshots can carry isolated plug-in bindings. */
	readonly renderNativePlugins?: boolean;
	/** Set by the desktop projection paths that can open the denoising model. */
	readonly desktopHosted?: boolean;
	/** Source IDs whose browser filesystem can expose an oriented WAVE view. */
	readonly virtualAudioSources?: ReadonlySet<string>;
}

export interface TracktionPlaybackArchiveProjection {
	readonly playbackRate: number;
	readonly savedEffects?: boolean;
	readonly pcm?: true;
}

export function isTracktionPlaybackRate(value: unknown): value is number {
	return typeof value === 'number' && value >= PLAY_AT_SPEED_MINIMUM_RATE && value <= PLAY_AT_SPEED_MAXIMUM_RATE;
}

export function tracktionPlaybackFrame(frame: number, rate: number): number {
	return Math.round(frame / rate);
}

export function readTracktionEditProjection(value: unknown): TracktionEditProjection {
	if (value === undefined) return {};
	const { previewTrackId, playbackRate, timelineOnly, includeTrackPan } = readClosedDomainRecord(value, 'Tracktion Edit projection',
		['previewTrackId', 'playbackRate', 'timelineOnly', 'includeTrackPan'], []);
	if (previewTrackId !== undefined && !isTracktionCutPreviewTrack(previewTrackId)) throw new TypeError('The Tracktion cut preview track is invalid.');
	if (playbackRate !== undefined && !isTracktionPlaybackRate(playbackRate)) throw new RangeError('The Tracktion playback rate is out of range.');
	if (timelineOnly !== undefined && typeof timelineOnly !== 'boolean') throw new TypeError('The Tracktion timeline projection is invalid.');
	if (includeTrackPan !== undefined && includeTrackPan !== false) throw new TypeError('The Tracktion pan projection is invalid.');
	return { ...(previewTrackId !== undefined && { previewTrackId }), ...(playbackRate !== undefined && { playbackRate }),
		...(timelineOnly !== undefined && { timelineOnly }), ...(includeTrackPan === false && { includeTrackPan }) };
}

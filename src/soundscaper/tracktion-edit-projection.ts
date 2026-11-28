/* SPDX-License-Identifier: AGPL-3.0-only */

import { PLAY_AT_SPEED_MAXIMUM_RATE, PLAY_AT_SPEED_MINIMUM_RATE } from '../common/editor/engine/buffer-math.ts';
import { readClosedDomainRecord } from '../common/foundation/closed-domain-value.ts';
import { isTracktionCutPreviewTrack } from './tracktion-snapshot-render-contract.ts';

export interface TracktionEditProjection {
	readonly previewTrackId?: string;
	readonly playbackRate?: number;
}

export function isTracktionPlaybackRate(value: unknown): value is number {
	return typeof value === 'number' && value >= PLAY_AT_SPEED_MINIMUM_RATE && value <= PLAY_AT_SPEED_MAXIMUM_RATE;
}

export function tracktionPlaybackFrame(frame: number, rate: number): number {
	return Math.round(frame / rate);
}

export function readTracktionEditProjection(value: unknown): TracktionEditProjection {
	if (value === undefined) return {};
	const { previewTrackId, playbackRate } = readClosedDomainRecord(value, 'Tracktion Edit projection', ['previewTrackId', 'playbackRate'], []);
	if (previewTrackId !== undefined && !isTracktionCutPreviewTrack(previewTrackId)) throw new TypeError('The Tracktion cut preview track is invalid.');
	if (playbackRate !== undefined && !isTracktionPlaybackRate(playbackRate)) throw new RangeError('The Tracktion playback rate is out of range.');
	return { ...(previewTrackId !== undefined && { previewTrackId }), ...(playbackRate !== undefined && { playbackRate }) };
}

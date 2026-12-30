/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AudioTrackFreezeV1 } from '../common/editor/audio-track-freeze-v21.ts';
import {
	readClosedDomainArray, readClosedDomainField, type ClosedDomainRecord,
} from '../common/foundation/closed-domain-value.ts';
import { isObjectValue } from '../common/foundation/object-value.ts';
import { isNonEmptyString } from '../common/foundation/scalar-admission.ts';

// Match the V1 freeze digest's timeline collection bound.
const MAXIMUM_FREEZE_CLIPS = 100_000;

export type FreezeTrackClipSelector = (track: ClosedDomainRecord) => readonly ClosedDomainRecord[];

/** Place the verified body at its exact captured sample position for playback. */
export function renderedFreezeClip(id: string, freeze: AudioTrackFreezeV1): ClosedDomainRecord {
	return Object.freeze({
		id, kind: 'audio', sourceId: freeze.derivedSourceId, title: 'Frozen track render',
		timelineStartFrame: freeze.renderStartFrame, sourceStartFrame: 0,
		sourceDurationFrames: freeze.renderFrameCount, durationFrames: freeze.renderFrameCount,
		trimStartFrames: 0, trimEndFrames: 0, gain: 1, fadeInFrames: 0, fadeOutFrames: 0,
		reversed: false, inverted: false, envelope: Object.freeze([]), groupId: null, color: 'auto',
		pitchCents: 0, speedRatio: 1, preserveFormants: false, stretchToTempo: false,
		renderCacheRevision: 0, avLinkId: null, binItemId: null, opaqueExtensions: Object.freeze({}),
		anchor: 'sample', musicalStartBeat: null, musicalExtent: 'fixedSamples',
		musicalDurationBeats: null, warpMap: null,
	});
}

/** Admit the timeline once per operation, then resolve each track's authored clip order. */
export function createFreezeTrackClipSelector(timeline: readonly ClosedDomainRecord[]): FreezeTrackClipSelector {
	let clipsById: ReadonlyMap<string, ClosedDomainRecord> | undefined;
	return track => {
		const clips = clipsById ??= indexFreezeClips(timeline);
		const clipIds = readClosedDomainArray(readClosedDomainField(track, 'clipIds', 'frozen audio track'),
			'frozen audio track.clipIds', 1, MAXIMUM_FREEZE_CLIPS);
		return clipIds.map(clipId => {
			const clip = typeof clipId === 'string' ? clips.get(clipId) : undefined;
			if (!clip) throw new ReferenceError('The frozen track clip does not exist in the timeline.');
			return clip;
		});
	};
}

function indexFreezeClips(timeline: readonly ClosedDomainRecord[]): ReadonlyMap<string, ClosedDomainRecord> {
	const clips = readClosedDomainArray(timeline, 'audio track freeze clips', 1, MAXIMUM_FREEZE_CLIPS);
	const index = new Map<string, ClosedDomainRecord>();
	for (const [position, value] of clips.entries()) {
		const label = `audio track freeze clips[${position}]`;
		if (!isObjectValue(value)) throw new TypeError(`${label} must be a plain record.`);
		const prototype: unknown = Object.getPrototypeOf(value);
		if (Array.isArray(value) || (prototype !== Object.prototype && prototype !== null)) {
			throw new TypeError(`${label} must be a plain object.`);
		}
		const clip = value as ClosedDomainRecord;
		for (const key of Reflect.ownKeys(clip)) {
			if (typeof key !== 'string') throw new TypeError(`${label} contains an unsupported field.`);
			readClosedDomainField(clip, key, label);
		}
		const id = readClosedDomainField(clip, 'id', label);
		if (!isNonEmptyString(id)) throw new TypeError(`${label}.id must be nonempty.`);
		if (index.has(id)) throw new RangeError(`The freeze digest clips contain duplicate ID ${id}.`);
		index.set(id, clip);
	}
	return index;
}

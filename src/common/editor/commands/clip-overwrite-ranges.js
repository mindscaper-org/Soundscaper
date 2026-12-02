/* SPDX-License-Identifier: AGPL-3.0-only */

import { compareCodeUnits } from '../code-unit-order.ts';
import {
	clipEndFrame,
	clipsOverlap,
} from '../project.js';
import {
	hasSequenceGeometryProjectAuthority,
} from '../project-schema-version.ts';
import { createClipEditIndex } from './clip-edit-index.ts';
import { createOverwriteCutCatalog, remainingRangesAfterCuts } from './overwrite-intervals.ts';
import {
	sampleFrameToVideoFrame,
	videoFrameToSampleFrame,
} from '../timeline-time.ts';

// foundation-edit-matrix: move
// foundation-edit-matrix: roll
// foundation-edit-matrix: slip
// foundation-edit-matrix: slide
// foundation-edit-matrix: rate-stretch

/**
 * What an overwrite removes, and what survives it.
 *
 * An overwrite is defined by the span it lands on rather than by the clips already there,
 * so a clip it lands across can survive as two segments, one on each side, and a clip it
 * covers entirely does not survive at all. Working the surviving ranges out before any
 * clip is written is what lets the command refuse an overlap it cannot resolve instead of
 * leaving the timeline half-edited.
 */

export function assertNonOverlappingClips(trackId, clips) {
	const ordered = [...clips].sort((left, right) => left.timelineStartFrame - right.timelineStartFrame || compareCodeUnits(left.id, right.id));
	for (let index = 1; index < ordered.length; index += 1) {
		if (clipsOverlap(ordered[index - 1], ordered[index])) {
			throw new RangeError(`Clip overlaps existing material on track ${trackId}.`);
		}
	}
}

export function overwriteClipRanges(project, state) {
	const tracks = project.tracks.filter((track) => Array.isArray(track.clipIds));
	const movingIds = new Set(state.map((item) => item.clip.id));
	const clipIndex = createClipEditIndex(project.clips);
	const cutsByTrack = createOverwriteCutCatalog();
	const conformedCutByAvLinkId = new Map();
	const conformedCutByClipId = new Map();
	for (const item of state) {
		if (item.updated.kind !== 'video') continue;
		const cut = conformedOverwriteCut(project, item);
		conformedCutByClipId.set(item.clip.id, cut);
		if (item.updated.avLinkId) conformedCutByAvLinkId.set(item.updated.avLinkId, cut);
	}
	for (const item of state) {
		const cut = conformedCutByClipId.get(item.clip.id)
			?? (item.updated.avLinkId ? conformedCutByAvLinkId.get(item.updated.avLinkId) : null)
			?? item.updated;
		cutsByTrack.append(item.track.id, [cut.timelineStartFrame, clipEndFrame(cut)]);
	}
	propagateLinkedCuts(project.clips, tracks, movingIds, clipIndex, cutsByTrack);

	const rangesByClipId = new Map();
	for (const track of tracks) {
		const cuts = cutsByTrack.prepare(track.id);
		if (!cuts) continue;
		for (const clipId of track.clipIds) {
			if (movingIds.has(clipId)) continue;
			const clip = clipIndex.require(clipId);
			const ranges = remainingRangesAfterCuts(clip.timelineStartFrame, clipEndFrame(clip), cuts);
			if (ranges) rangesByClipId.set(clip.id, ranges);
		}
	}
	return rangesByClipId;
}

function propagateLinkedCuts(clips, tracks, movingIds, clipIndex, cutsByTrack) {
	const clipsByAvLinkId = new Map();
	for (const clip of clips) {
		const linkId = clip.avLinkId;
		if (!linkId || movingIds.has(clip.id)) continue;
		const linked = clipsByAvLinkId.get(linkId) || [];
		linked.push(clip);
		clipsByAvLinkId.set(linkId, linked);
	}
	if (!clipsByAvLinkId.size) return;
	const tracksById = new Map();
	const trackIdByClipId = new Map();
	for (const track of tracks) {
		tracksById.set(track.id, track);
		for (const clipId of track.clipIds) trackIdByClipId.set(clipId, track.id);
	}
	const linkedClipsByTrack = new Map();
	// Appending to the catalog queues new cuts while the iterator drains existing work.
	for (const { trackId, cut } of cutsByTrack.pending) {
		let linkedClips = linkedClipsByTrack.get(trackId);
		if (!linkedClips) {
			linkedClips = [];
			for (const id of tracksById.get(trackId)?.clipIds ?? []) {
				if (movingIds.has(id)) continue;
				const clip = clipIndex.require(id);
				if (clip.avLinkId) linkedClips.push(clip);
			}
			linkedClipsByTrack.set(trackId, linkedClips);
		}
		for (const clip of linkedClips) {
			if (!(clip.timelineStartFrame < cut[1] && cut[0] < clipEndFrame(clip))) continue;
			for (const linked of clipsByAvLinkId.get(clip.avLinkId) ?? []) {
				const destination = trackIdByClipId.get(linked.id);
				if (linked.id !== clip.id && destination && destination !== trackId) cutsByTrack.append(destination, cut);
			}
		}
	}
}

export function conformedOverwriteCut(project, item) {
	if (!hasSequenceGeometryProjectAuthority(project) || item.updated.kind !== 'video') return item.updated;
	const owningSequence = project.sequences?.find((candidate) => (
		Array.isArray(candidate.trackIds) && candidate.trackIds.includes(item.track?.id)
	));
	const sequenceId = owningSequence?.id ?? item.updated.sequenceId ?? project.primarySequenceId;
	const sequence = project.sequences?.find((candidate) => candidate.id === sequenceId);
	if (!sequence) throw new ReferenceError(`Video clip ${item.clip.id} references a missing sequence.`);
	const baseSequenceStart = item.clip.sequenceStartFrame;
	const baseSequenceEnd = baseSequenceStart + item.clip.sequenceFrameCount;
	const requestedStartDelta = item.updated.timelineStartFrame - item.clip.timelineStartFrame;
	const requestedEndDelta = clipEndFrame(item.updated) - clipEndFrame(item.clip);
	const changesSequence = sequenceId !== item.clip.sequenceId;
	const sequenceStart = changesSequence
		? sampleFrameToVideoFrame(item.updated.timelineStartFrame, sequence.rate, project.sampleRate, 'point')
		: baseSequenceStart + sampleFrameToVideoFrame(
			requestedStartDelta,
			sequence.rate,
			project.sampleRate,
			'point',
		);
	const sequenceEnd = changesSequence && requestedStartDelta === requestedEndDelta
		? sequenceStart + item.clip.sequenceFrameCount
		: changesSequence
			? sampleFrameToVideoFrame(clipEndFrame(item.updated), sequence.rate, project.sampleRate, 'point')
			: baseSequenceEnd + sampleFrameToVideoFrame(
				requestedEndDelta,
				sequence.rate,
				project.sampleRate,
				'point',
			);
	if (sequenceStart < 0 || sequenceEnd <= sequenceStart) {
		throw new RangeError(`Video clip ${item.clip.id} does not retain a positive frame-grid range.`);
	}
	const timelineStartFrame = videoFrameToSampleFrame(
		sequenceStart,
		sequence.rate,
		project.sampleRate,
		'point',
	);
	const timelineEndFrame = videoFrameToSampleFrame(
		sequenceEnd,
		sequence.rate,
		project.sampleRate,
		'point',
	);
	return { timelineStartFrame, durationFrames: timelineEndFrame - timelineStartFrame };
}

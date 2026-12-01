/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { overwriteClipRanges } from '../src/common/editor/commands/clip-overwrite-ranges.js';

test('overwrite resolves a large target track without repeated clip catalog scans', () => {
	let idReads = 0;
	const clips = Array.from({ length: 1_000 }, (_, index) => ({
		get id() { idReads += 1; return `clip-${String(index)}`; },
		timelineStartFrame: index * 10,
		durationFrames: 5,
	}));
	const track = { id: 'target', clipIds: clips.map(clip => clip.id) };
	const moving = { id: 'moving', timelineStartFrame: 0, durationFrames: 2 };
	idReads = 0;
	const ranges: unknown = overwriteClipRanges({ clips, tracks: [track] }, [{ clip: moving, track, updated: moving }]);
	assert.deepEqual(ranges, new Map([['clip-0', [[2, 5]]]]));
	assert.ok(idReads <= 3_000, `overwrite read ${String(idReads)} clip IDs`);
});

test('overwrite propagates cuts through a linked chain without rescanning unrelated material', () => {
	const chainLength = 100;
	let unlinkedReads = 0;
	const tracks = Array.from({ length: chainLength }, (_, index) => ({ id: `track-${String(index)}`, clipIds: [] as string[] }));
	const linkedClips = tracks.flatMap((track, index) => {
		const clips = [index - 1, index].filter(link => link >= 0 && link < chainLength - 1).map(link => ({
			id: `${track.id}-link-${String(link)}`,
			avLinkId: `link-${String(link)}`,
			timelineStartFrame: 0,
			durationFrames: 10,
		}));
		track.clipIds.push(...clips.map(clip => clip.id));
		return clips;
	});
	const unlinked = Array.from({ length: 100 }, (_, index) => ({
		id: `unlinked-${String(index)}`,
		get avLinkId() { unlinkedReads += 1; return null; },
		timelineStartFrame: 30 + index * 10,
		durationFrames: 10,
	}));
	const lastTrack = tracks.at(-1)!;
	lastTrack.clipIds.push(...unlinked.map(clip => clip.id));
	const moving = { id: 'moving', timelineStartFrame: 2, durationFrames: 3 };
	const ranges: unknown = overwriteClipRanges({ clips: [...linkedClips, ...unlinked], tracks }, [
		{ clip: moving, track: lastTrack, updated: moving },
		{ clip: { ...moving, id: 'duplicate-cut' }, track: lastTrack, updated: moving },
	]);
	assert.deepEqual(ranges, new Map(linkedClips.map(clip => [clip.id, [[0, 2], [5, 10]]])));
	assert.ok(unlinkedReads <= 2 * unlinked.length, `overwrite inspected unlinked clips ${String(unlinkedReads)} times`);
});

test('overwrite keeps exact gaps when many cuts arrive out of timeline order', () => {
	const count = 2_000;
	const track = { id: 'target', clipIds: ['long', 'late'] };
	const clip = { id: 'long', timelineStartFrame: 0, durationFrames: count * 4 };
	const late = { id: 'late', timelineStartFrame: count * 4, durationFrames: 10 };
	const state = Array.from({ length: count }, (_, index) => {
		const moving = { id: `moving-${String(index)}`, timelineStartFrame: (count - index - 1) * 4, durationFrames: 2 };
		return { clip: moving, track, updated: moving };
	});
	assert.deepEqual(overwriteClipRanges({ clips: [clip, late], tracks: [track] }, state), new Map([
		['long', Array.from({ length: count }, (_, index) => [index * 4 + 2, index * 4 + 4])],
	]));
});

test('an adjacent cut only propagates through the links that it individually overlaps', () => {
	const clips = [
		{ id: 'left', avLinkId: 'left', timelineStartFrame: 0, durationFrames: 5 },
		{ id: 'right', avLinkId: 'right', timelineStartFrame: 5, durationFrames: 5 },
		{ id: 'left-partner', avLinkId: 'left', timelineStartFrame: 0, durationFrames: 10 },
		{ id: 'right-partner', avLinkId: 'right', timelineStartFrame: 0, durationFrames: 10 },
	];
	const track = { id: 'target', clipIds: ['left', 'right'] };
	const tracks = [track, { id: 'left-track', clipIds: ['left-partner'] }, { id: 'right-track', clipIds: ['right-partner'] }];
	const state = [3, 5].map(timelineStartFrame => {
		const clip = { id: `moving-${String(timelineStartFrame)}`, timelineStartFrame, durationFrames: 2 };
		return { clip, track, updated: clip };
	});
	assert.deepEqual(overwriteClipRanges({ clips, tracks }, state), new Map([
		['left', [[0, 3]]],
		['right', [[7, 10]]],
		['left-partner', [[0, 3], [5, 10]]],
		['right-partner', [[0, 5], [7, 10]]],
	]));
});

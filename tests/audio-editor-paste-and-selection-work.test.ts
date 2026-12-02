/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { existingPasteOverlap, pendingPasteAdmission } from '../src/common/editor/commands/clipboard-paste-overlap.ts';
import { createClipboardDescriptor, pasteClipboard, preparePasteCommand } from '../src/common/editor/commands/clipboard-runtime.js';
import { createProjectSourceBinRuntimeHandlers } from '../src/common/editor/commands/project-source-bin-runtime.js';
import { commandFixture, countPropertyReads } from './helpers/round3-command-fixtures.ts';

function pastedIds() {
	let next = 0;
	return () => `pasted-${String(next++)}`;
}

test('reject paste queries existing ranges without reading every clip for every addition', context => {
	const project = commandFixture(1_000);
	const clipboard = createClipboardDescriptor(project, { startFrame: 0, endFrame: 20_000 });
	const command = preparePasteCommand(clipboard, { atFrame: 100_000 }, pastedIds());
	const reads = countPropertyReads(project.clips, 'timelineStartFrame');
	pasteClipboard(project, command);
	assert.equal(project.clips.length, 1_200);
	context.diagnostic(`${String(reads())} existing start reads for 200 additions into 1,000 clips`);
	assert.ok(reads() < 5_000, `existing geometry was read ${String(reads())} times`);
});

test('reject paste admits ordered new clips without scanning its pending clip list', () => {
	const project = commandFixture(200);
	const clipboard = createClipboardDescriptor(project, { startFrame: 0, endFrame: 20_000 });
	const command = preparePasteCommand(clipboard, { atFrame: 20_000 }, pastedIds());
	const some = Array.prototype.some;
	let pendingVisits = 0;
	Array.prototype.some = function (
		this: unknown[], predicate: (item: unknown, index: number, items: unknown[]) => unknown, thisArg: unknown,
	) {
		const first = this[0] as { id?: unknown } | undefined;
		if (typeof first?.id === 'string' && first.id.startsWith('pasted-')) pendingVisits += this.length;
		return some.call(this, predicate, thisArg);
	};
	try { pasteClipboard(project, command); } finally { Array.prototype.some = some; }
	assert.equal(project.clips.length, 400);
	assert.equal(pendingVisits, 0);
});

test('paste preparation bounds inventory lookups across a dense ripple track', context => {
	const project = commandFixture(1_000);
	const clipboard = createClipboardDescriptor(project, { startFrame: 0, endFrame: 20 });
	const idReads = countPropertyReads(project.clips, 'id');
	const command = preparePasteCommand(clipboard, { atFrame: 10, mode: 'insert-track', project }, pastedIds());
	assert.equal(command.collisionClipIds?.length, 1_000);
	assert.equal(command.splitClipIds?.['clip-0'], 'pasted-1');
	context.diagnostic(`${String(idReads())} clip-ID reads to prepare a 1,000-clip ripple`);
	assert.ok(idReads() < 12_000, `ripple preparation read ${String(idReads())} clip IDs`);
});

test('paste preparation resolves the same track span once across its clip inventory', () => {
	const project = commandFixture(1_000);
	const clipboard = createClipboardDescriptor(project, { startFrame: 0, endFrame: 20 });
	const reads = countPropertyReads(project.tracks, 'id');
	const command = preparePasteCommand(clipboard, { atFrame: 10, mode: 'insert-track', project }, pastedIds());
	assert.equal(command.splitClipIds?.['clip-0'], 'pasted-1');
	assert.ok(reads() < 30, `span preparation read the track ID ${String(reads())} times`);
});

test('multi-track paste shares destination lookups and clip inventory across track sorts', context => {
	const count = 150;
	const project = commandFixture(count, count);
	const clipboard = createClipboardDescriptor(project, { startFrame: 0, endFrame: count * 100 });
	const command = preparePasteCommand(clipboard, { atFrame: count * 100 }, pastedIds());
	const clipReads = countPropertyReads(project.clips, 'id');
	const trackReads = countPropertyReads(project.tracks, 'id');
	pasteClipboard(project, command);
	assert.equal(project.clips.length, count * 2);
	assert.deepEqual(project.tracks.map(track => track.clipIds.length), Array.from({ length: count }, () => 2));
	context.diagnostic(`${String(trackReads())} track-ID reads and ${String(clipReads())} existing clip-ID reads for ${String(count)} destination tracks`);
	assert.ok(trackReads() < count * 12, `destination validation read ${String(trackReads())} track IDs`);
	assert.ok(clipReads() < count * 12, `track sorting read ${String(clipReads())} clip IDs`);
});

test('bulk selection validates all clip and track IDs through bounded inventory passes', () => {
	const count = 180;
	const project = commandFixture(count, count);
	const trackIds = project.tracks.map(track => track.id);
	const clipIds = project.clips.map(clip => clip.id);
	const clipReads = countPropertyReads(project.clips, 'id');
	const trackReads = countPropertyReads(project.tracks, 'id');
	const select = createProjectSourceBinRuntimeHandlers(() => {})['selection/set'];
	select(project, { startFrame: 0, endFrame: count * 100, trackIds, clipIds });
	assert.deepEqual((project.selection as { clipIds?: unknown }).clipIds, clipIds);
	assert.ok(trackReads() < count * 5, `selection read ${String(trackReads())} track IDs`);
	assert.ok(clipReads() < count * 5, `selection read ${String(clipReads())} clip IDs`);
});

test('bulk selection retains validation order and rejects missing clips without publication', () => {
	const project = commandFixture(8, 8);
	const select = createProjectSourceBinRuntimeHandlers(() => {})['selection/set'];
	const valid = { startFrame: 0, endFrame: 100, trackIds: project.tracks.map(track => track.id), clipIds: project.clips.map(clip => clip.id) };
	const before = project.selection;
	assert.throws(() => select(project, { ...valid, trackIds: [...valid.trackIds, 'missing-track'],
		clipIds: ['missing-clip', ...valid.clipIds] }), /Unknown track: missing-track\./u);
	assert.throws(() => select(project, { ...valid, clipIds: ['missing-clip', ...valid.clipIds, 'second-missing'] }), /Unknown clip: missing-clip\./u);
	assert.equal(project.selection, before);
});

test('indexed paste overlap handles nested, unsorted and touching ranges', () => {
	const range = (timelineStartFrame: number, durationFrames: number) => ({ timelineStartFrame, durationFrames });
	const existing = [range(10, 500), ...Array.from({ length: 60 }, (_, index) => range(index * 17 + 25, 4))];
	const query = existingPasteOverlap([...existing].reverse(), 10);
	for (let start = 10; start < 1_060; start += 1) {
		const clip = range(start, start % 10 + 1);
		const expected = existing.some(candidate => candidate.timelineStartFrame < start + clip.durationFrames
			&& start < candidate.timelineStartFrame + candidate.durationFrames);
		assert.equal(query(clip), expected, `start ${String(start)}`);
	}
});

test('pending admission still checks interior additions and ignores rejected clips', () => {
	const admit = pendingPasteAdmission();
	function add(timelineStartFrame: number, durationFrames: number) { return admit({ timelineStartFrame, durationFrames }); }
	assert.equal(add(30, 10), true);
	assert.equal(add(0, 5), true);
	assert.equal(add(10, 10), true);
	assert.equal(add(4, 20), false);
	assert.equal(add(20, 10), true);
	assert.equal(add(40, 4), true);
});

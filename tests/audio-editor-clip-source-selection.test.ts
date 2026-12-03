/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { clipSourceSelection, clipSourceSelectionDisplay } from '../src/common/editor/ui/inspector/clip-source-selection.ts';
import { projectRexSliceGuides } from '../src/common/editor/ui/inspector/rex-slice-guide-projection.ts';
import type { ClipSourceTimingProject } from '../src/common/editor/clip-source-timing.ts';
const project: ClipSourceTimingProject = { sampleRate: 1000, tempoMap: { mode: 'musical', events: [{ beat: { num: 0, den: 1 }, bpm: { num: 120, den: 1 } }] } };
const clip = { sourceStartFrame: 200, sourceDurationFrames: 200, timelineStartFrame: 800, durationFrames: 200, reversed: true };
const source = { sampleRate: 1000, frameCount: 1000 };

test('reversed source selections on either unused side exclude the clip at the seam', () => {
	assert.deepEqual(clipSourceSelection(project, clip, source, { startFrame: 100, endFrame: 200 }).source, { startFrame: 100, endFrame: 200 });
	assert.deepEqual(clipSourceSelection(project, clip, source, { startFrame: 400, endFrame: 500 }).source, { startFrame: 400, endFrame: 500 });
});
test('a selection inside reversed audio maps exactly to its selected source samples', () => {
	assert.deepEqual(clipSourceSelection(project, clip, source, { startFrame: 250, endFrame: 300 }).source, { startFrame: 300, endFrame: 350 });
});
test('crossing a reversed seam expands the visible selection to the contiguous source range before applying effects', () => {
	assert.deepEqual(clipSourceSelection(project, clip, source, { startFrame: 100, endFrame: 300 }), {
		display: { startFrame: 100, endFrame: 400 }, source: { startFrame: 100, endFrame: 400 },
	});
	assert.deepEqual(clipSourceSelection(project, clip, source, { startFrame: 300, endFrame: 500 }), {
		display: { startFrame: 200, endFrame: 500 }, source: { startFrame: 200, endFrame: 500 },
	});
});


for (const reversed of [false, true]) for (const selected of [
	{ startFrame: 100, endFrame: 200 }, { startFrame: 100, endFrame: 400 },
	{ startFrame: 250, endFrame: 300 }, { startFrame: 200, endFrame: 500 },
	{ startFrame: 400, endFrame: 500 },
]) test(`source result highlight represents the same native interval, reversed=${reversed}, ${JSON.stringify(selected)}`, () => {
	const current = { ...clip, reversed };
	const display = clipSourceSelectionDisplay(project, current, source, selected);
	assert.deepEqual(clipSourceSelection(project, current, source, display).source, selected);
});

for (const reversed of [false, true]) test(`source result highlight maps one retained loop period, reversed=${reversed}`, () => {
	const current = { ...clip, reversed, durationFrames: 600, opaqueExtensions: { 'org.soundscaper.clip-loop/v1': { periodFrames: 200, offsetFrames: 25 } } };
	for (const selected of [{ startFrame: 250, endFrame: 300 }, { startFrame: 200, endFrame: 400 }]) {
		const display = clipSourceSelectionDisplay(project, current, source, selected);
		assert.deepEqual(clipSourceSelection(project, current, source, display).source, selected);
	}
});


test('source result highlight uses the nonlinear warp inverse before publishing native selection', () => {
	const current = { ...clip, reversed: false, durationFrames: 600, warpMap: { feature: 'audio-warp' as const, points: [
		{ outer: 0, source: 200, mode: 'forward' as const },
		{ outer: 200, source: 250, mode: 'forward' as const },
		{ outer: 600, source: 400, mode: 'forward' as const },
	] } };
	for (const selected of [{ startFrame: 250, endFrame: 300 }, { startFrame: 200, endFrame: 400 }, { startFrame: 100, endFrame: 500 }]) {
		assert.deepEqual(clipSourceSelection(project, current, source, clipSourceSelectionDisplay(project, current, source, selected)).source, selected);
	}
});

test('REX guides follow the selected clip source crop rather than its absolute project position', () => {
	const rex = { ...source, opaqueExtensions: { 'soundscaper.rex-loop': { sliceFrames: [0, 200, 300, 400] } } };
	const window = { startFrame: 0, endFrame: 1000, width: 1000 };
	const forward = { ...clip, reversed: false, durationFrames: 400 };
	const expected = [
		{ sourceFrame: 200, displayFrame: 200, number: 2 },
		{ sourceFrame: 300, displayFrame: 400, number: 3 },
	];
	assert.deepEqual(projectRexSliceGuides(project, forward, rex, window), expected);
	assert.deepEqual(projectRexSliceGuides(project, { ...forward, timelineStartFrame: 1800 }, rex, window), expected);
	assert.deepEqual(projectRexSliceGuides(project, { ...forward, sourceStartFrame: 250, sourceDurationFrames: 150, durationFrames: 300 }, rex, window), [
		{ sourceFrame: 300, displayFrame: 350, number: 3 },
	]);
});

test('the first REX slice guide remains visible at the end of a reversed clip', () => {
	const rex = { ...source, opaqueExtensions: { 'soundscaper.rex-loop': { sliceFrames: [200] } } };
	const window = { startFrame: 0, endFrame: 1000, width: 1000 };
	assert.deepEqual(projectRexSliceGuides(project, clip, rex, window), [
		{ sourceFrame: 200, displayFrame: 400, number: 1 },
	]);
});

test('REX guides align repeated and warped slices with the visible audio', () => {
	const rex = { ...source, opaqueExtensions: { 'soundscaper.rex-loop': { sliceFrames: [250] } } };
	const window = { startFrame: 200, endFrame: 800, width: 600 };
	const repeated = { ...clip, durationFrames: 600, opaqueExtensions: { 'org.soundscaper.clip-loop/v1': { periodFrames: 200, offsetFrames: 25 } } };
	assert.deepEqual(projectRexSliceGuides(project, repeated, rex, window).map(guide => guide.displayFrame), [325, 525, 725]);
	const downbeat = { ...rex, opaqueExtensions: { 'soundscaper.rex-loop': { sliceFrames: [200] } } };
	assert.deepEqual(projectRexSliceGuides(project, { ...repeated, reversed: false }, downbeat, window).map(guide => guide.displayFrame), [375, 575, 775]);
	const warped = { ...clip, reversed: false, durationFrames: 600, warpMap: { feature: 'audio-warp', points: [
		{ outer: 0, source: 200, mode: 'forward' },
		{ outer: 400, source: 250, mode: 'forward' },
		{ outer: 600, source: 400, mode: 'forward' },
	] } };
	assert.deepEqual(projectRexSliceGuides(project, warped, rex, window).map(guide => guide.displayFrame), [600]);
});

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { EditorControllerLifetime } from '../src/common/editor/controller/shared/lifecycle.ts';
import { createSourceMonitorService } from '../src/common/editor/controller/clip-video/internal/source-monitor-service.ts';

const RATE = Object.freeze({ num: 25, den: 1 });
const COUNT = 250;

function harness(overrides: Record<string, unknown> = {}, immutableProjectGenerations = false) {
	let published = 0;
	let project: Record<string, unknown> = {
		id: 'monitor-project',
		sampleRate: 48_000,
		primarySequenceId: 'main',
		sequences: [{ id: 'main', rate: RATE }],
		tracks: [],
		clips: [],
		sources: [
			{ id: 'take-1-video', kind: 'video', name: 'Take 1', frameRate: RATE, sourceFrameCount: COUNT },
			{ id: 'take-2-video', kind: 'video', name: 'Take 2', frameRate: RATE, sourceFrameCount: 100 },
			{ id: 'take-1-audio', kind: 'audio', frameCount: 480_000, sampleRate: 48_000 },
		],
		projectBin: {
			clips: [
				{ id: 'bin-video', kind: 'video', binItemId: 'take-1', sourceId: 'take-1-video' },
				{ id: 'bin-audio', kind: 'audio', binItemId: 'take-1', sourceId: 'take-1-audio' },
				{ id: 'bin-video-2', kind: 'video', binItemId: 'take-2', sourceId: 'take-2-video' },
			],
		},
		...overrides,
	};
	const service = createSourceMonitorService({
		lifetime: new EditorControllerLifetime(),
		getProject: () => project,
		publishProjectState: () => { published += 1; },
		immutableProjectGenerations,
	});
	return {
		service,
		publishedCount: () => published,
		setProject: (next: Record<string, unknown>) => { project = next; },
		project: () => project,
	};
}

test('a closed monitor answers empty rather than describing nothing', () => {
	const { service } = harness();
	assert.deepEqual(service.view(), {
		binItemId: null,
		sourceId: null,
		sourceName: null,
		frameRate: null,
		sourceFrameCount: 0,
		positionFrame: 0,
		markIn: null,
		markOut: null,
		timecodeLabel: null,
		mediaSeconds: 0,
		openRevision: 0,
	});
});

test('opening a bin item opens its video source at the head', () => {
	const { service, publishedCount } = harness();
	const view = service.open('take-1');
	assert.equal(view.binItemId, 'take-1');
	assert.equal(view.sourceId, 'take-1-video');
	assert.equal(view.sourceName, 'Take 1');
	assert.equal(view.sourceFrameCount, COUNT);
	assert.equal(view.positionFrame, 0);
	assert.equal(view.timecodeLabel, '00:00:00:00');
	assert.equal(publishedCount(), 1);
	assert.throws(() => service.open('missing'), ReferenceError);
});

test('reopening the same source begins a new session without treating marking or seeking as an opening', () => {
	const { service } = harness();
	const first = service.open('take-1');
	assert.equal(first.openRevision, 1);
	assert.equal(service.seek(25).openRevision, 1);
	assert.equal(service.markIn().openRevision, 1);
	const matched = service.openSource('take-1-video', { positionFrame: 5, markIn: 5, markOut: 15 });
	assert.equal(matched.openRevision, 2);
	assert.equal(matched.positionFrame, 5);
	assert.equal(service.seekMediaTime(0.4).openRevision, 2);
	assert.equal(service.open('take-1').openRevision, 3);
});

test('bin item removal and source replacement withdraw edit authority from a retained picture', () => {
	const { project, service, setProject } = harness({}, true);
	const originalProject = project();
	const opened = service.open('take-1', { positionFrame: 30, markIn: 24, markOut: 40 });
	assert.deepEqual(service.points('take-1', 1), { sourceIn: 24, sourceOut: 40 });

	setProject({ ...originalProject, projectBin: { clips: [] } });
	assert.deepEqual(service.view(), { ...opened, binItemId: null });
	assert.equal(service.points('take-1', 1), null);

	setProject({ ...originalProject, projectBin: { clips: [
		{ id: 'bin-video', kind: 'video', binItemId: 'take-1', sourceId: 'take-2-video' },
		{ id: 'another-bin-video', kind: 'video', binItemId: 'another-take', sourceId: 'take-1-video' },
	] } });
	assert.deepEqual(service.view(), { ...opened, binItemId: null });
	assert.equal(service.points('take-1', 1), null);
	assert.equal(service.points('another-take', 1), null);
	// The edit resolver uses the first video in this group, so a later copy of
	// the monitored source cannot lend its marks to a different first member.
	setProject({ ...originalProject, projectBin: { clips: [
		{ id: 'preferred-video', kind: 'video', binItemId: 'take-1', sourceId: 'take-2-video' },
		{ id: 'bin-video', kind: 'video', binItemId: 'take-1', sourceId: 'take-1-video' },
	] } });
	assert.deepEqual(service.view(), { ...opened, binItemId: null });

	setProject(originalProject);
	assert.deepEqual(service.view(), opened);
	assert.deepEqual(service.points('take-1', 1), { sourceIn: 24, sourceOut: 40 });
});

test('bin authorization follows the live inventory without rescanning immutable entries during playback', () => {
	let checks = 0;
	const item = { id: 'bin-video', kind: 'video', get binItemId() { checks += 1; return 'take-1'; }, sourceId: 'take-1-video' };
	const clips = [item];
	const immutable = harness({ projectBin: { clips } }, true);
	immutable.service.open('take-1');
	checks = 0;
	for (let frame = 0; frame < 64; frame++) assert.equal(immutable.service.seek(frame).binItemId, 'take-1');
	assert.equal(checks, 0);

	const mutable = harness({ projectBin: { clips } });
	mutable.service.open('take-1');
	clips.pop();
	assert.equal(mutable.service.view().binItemId, null);
});

test('the playhead moves in whole frames and stops at the media', () => {
	const { service } = harness();
	service.open('take-1');
	assert.equal(service.seek(100).positionFrame, 100);
	assert.equal(service.step(-1).positionFrame, 99);
	assert.equal(service.seek(-20).positionFrame, 0);
	assert.equal(service.step(-1).positionFrame, 0);
	assert.equal(service.seek(9_999).positionFrame, COUNT - 1);
	assert.equal(service.view().timecodeLabel, '00:00:09:24');
	// A media clock is derived from the frame, never the other way round.
	assert.equal(service.seek(25).mediaSeconds, 1.01);
});

test('playing one source in a large bin reuses its binding until the command project changes', () => {
	let identityReads = 0;
	const sources = Array.from({ length: 1_201 }, (_, index) => ({
		get id() { identityReads += 1; return `camera-${index}`; },
		kind: 'video', name: `Camera ${index}`, frameRate: RATE, sourceFrameCount: COUNT,
	}));
	const sourceId = 'camera-1200';
	const editor = harness({ sources }, true);
	assert.equal(editor.service.openSource(sourceId).sourceName, 'Camera 1200');
	identityReads = 0;
	for (let frame = 0; frame < 64; frame += 1) {
		assert.equal(editor.service.seekMediaTime((frame + 0.25) / RATE.num).positionFrame, frame);
		assert.equal(editor.service.view().positionFrame, frame);
	}
	assert.equal(identityReads, 0);

	const changed = { id: sourceId, kind: 'video', name: 'Updated camera', frameRate: RATE, sourceFrameCount: 30 };
	editor.setProject({ ...editor.project(), sources: [...sources.slice(0, -1), changed] });
	const view = editor.service.view();
	assert.equal(view.sourceName, 'Updated camera');
	assert.equal(view.positionFrame, 29);
	editor.setProject({ ...editor.project(), sources: sources.slice(0, -1) });
	assert.equal(editor.service.view().sourceId, null);
});

test('clock updates inside a held source frame leave the editor snapshot alone', () => {
	const { service, publishedCount } = harness({ sources: [
		{ id: 'camera', kind: 'video', frameRate: { num: 2, den: 1 }, sourceFrameCount: 20 },
	] });
	service.openSource('camera');
	for (let frame = 0; frame < 3; frame += 1) {
		for (const offset of [0.01, 0.2, 0.4]) {
			assert.equal(service.seekMediaTime(frame / 2 + offset).positionFrame, frame);
		}
	}
	assert.equal(publishedCount(), 3, 'only opening the source and crossing a frame boundary publish editor state');
});

test('marking uses the playhead and reports the pair the media can hold', () => {
	const { service } = harness();
	service.open('take-1');
	service.seek(40);
	assert.deepEqual(marks(service.markIn()), { markIn: 40, markOut: null });
	service.seek(89);
	assert.deepEqual(marks(service.markOut()), { markIn: 40, markOut: 90 });
	assert.deepEqual(service.points('take-1', 1), { sourceIn: 40, sourceOut: 90 });
	assert.deepEqual(marks(service.clearMarks()), { markIn: null, markOut: null });
	assert.deepEqual(service.points('take-1', 1), { sourceIn: 0, sourceOut: COUNT });
});

test('marks belong to the item they were set on', () => {
	const { service } = harness();
	service.open('take-1');
	service.seek(40);
	service.markIn();
	// Another item reads no marks at all rather than borrowing this range.
	assert.equal(service.points('take-2', 1), null);
	assert.equal(service.points(null, 1), null);
	assert.deepEqual(service.points('take-1', 2), { sourceIn: 40, sourceOut: null });
});

test('nothing is done to a monitor that is not open', () => {
	const { service, publishedCount } = harness();
	assert.equal(service.seek(10).sourceId, null);
	assert.equal(service.step(1).sourceId, null);
	assert.equal(service.markIn().sourceId, null);
	assert.equal(service.markOut().sourceId, null);
	assert.equal(service.clearMarks().sourceId, null);
	assert.equal(service.points('take-1', 1), null);
	assert.equal(publishedCount(), 0);
});

test('a source that leaves the document leaves the monitor empty', () => {
	const harnessed = harness();
	harnessed.service.open('take-1');
	harnessed.service.seek(40);
	harnessed.service.markIn();
	const project = harnessed.project();
	harnessed.setProject({
		...project,
		sources: (project.sources as Record<string, unknown>[]).filter((source) => source.id !== 'take-1-video'),
	});
	assert.equal(harnessed.service.view().sourceId, null);
	assert.equal(harnessed.service.points('take-1', 1), null);
});

test('a mutable source inventory remains live when a caller does not opt into immutable generations', () => {
	const sources = [{ id: 'camera', kind: 'video', frameRate: RATE, sourceFrameCount: COUNT }];
	const { service } = harness({ sources });
	service.openSource('camera');
	sources.pop();
	assert.equal(service.view().sourceId, null);
});

test('a shortened source drops the marks it can no longer hold', () => {
	const harnessed = harness();
	harnessed.service.open('take-1');
	harnessed.service.seek(200);
	harnessed.service.markIn();
	const project = harnessed.project();
	// A re-read that corrected the frame count leaves the mark past the end.
	harnessed.setProject({
		...project,
		sources: (project.sources as Record<string, unknown>[]).map((source) => (
			source.id === 'take-1-video' ? { ...source, sourceFrameCount: 100 } : source
		)),
	});
	const view = harnessed.service.view();
	assert.equal(view.sourceFrameCount, 100);
	assert.equal(view.positionFrame, 99, 'the playhead follows the media it can still show');
	assert.equal(view.markIn, null, 'the mark is dropped rather than moved to a frame nobody chose');
});

test('a source can be opened directly and still finds the item that carries it', () => {
	const { service } = harness();
	const view = service.openSource('take-2-video', { positionFrame: 10, markIn: 10, markOut: 40 });
	assert.equal(view.binItemId, 'take-2');
	assert.equal(view.positionFrame, 10);
	assert.deepEqual(marks(view), { markIn: 10, markOut: 40 });
	assert.deepEqual(service.points('take-2', 1), { sourceIn: 10, sourceOut: 40 });
});

test('closing forgets the position and the marks', () => {
	const { service } = harness();
	service.open('take-1');
	service.seek(40);
	service.markIn();
	assert.equal(service.close().sourceId, null);
	assert.equal(service.open('take-1').positionFrame, 0);
	assert.deepEqual(marks(service.view()), { markIn: null, markOut: null });
});

function marks(view: { markIn: number | null; markOut: number | null }) {
	return { markIn: view.markIn, markOut: view.markOut };
}

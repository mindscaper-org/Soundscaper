/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createGroupedEditorActions } from '../src/common/editor/controller/composition/action-facade.ts';
import { applyAudacityParityToMenus } from '../src/common/editor/audacity-action-parity.js';
import { createActionFacadeRuntime } from './helpers/action-facade-runtime-fixture.ts';
import { createTransportFixture } from './helpers/audio-editor-transport-fixture.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { clipboardProject, createClipboardCustody } from './helpers/clipboard-source-custody.ts';
import { AUDACITY_SHORTCUT_BINDINGS_BY_ACTION } from '../src/common/editor/audacity-shortcut-profile.ts';

const decorateMenus = applyAudacityParityToMenus as unknown as (
	menus: Array<{ id: string; label: string; onClick: () => void }>,
	options: { shortcuts: Record<string, string[]> },
) => Array<{ shortcut?: string }>;

test('C and X default bindings resolve to the new transport actions', () => {
	assert.deepEqual(AUDACITY_SHORTCUT_BINDINGS_BY_ACTION['play-cut-preview'], ['C']);
	assert.deepEqual(AUDACITY_SHORTCUT_BINDINGS_BY_ACTION['play-stop-select'], ['X']);
});

test('P transport play/pause pauses and resumes the active recording instead of starting playback', () => {
	const calls: string[] = [];
	const base = createActionFacadeRuntime();
	const runtime = new Proxy(base, {
		get(target, name, receiver) {
			if (name === 'capabilities') return { videoCompositing: false };
			if (name === 'state') return { ...target.state, recorder: {} };
			if (name === 'toggleRecordingPause') return () => { calls.push('recording-pause'); };
			if (name === 'handleTransport') return (action: string) => { calls.push(action); };
			return Reflect.get(target, name, receiver);
		},
	});
	const transport = createGroupedEditorActions(runtime).transport;
	void transport.playPause();
	void transport.playPause();
	assert.deepEqual(calls, ['recording-pause', 'recording-pause']);
});

test('pause menu actions show the canonical configurable P binding without duplicate defaults', () => {
	const menus = decorateMenus([
		{ id: 'action://playback/pause', label: 'Pause', onClick: () => undefined },
		{ id: 'action://record/pause', label: 'Pause recording', onClick: () => undefined },
	], { shortcuts: { 'action://playback/play': ['P'] } });
	assert.deepEqual(menus.map((item) => item.shortcut), ['P', 'P']);
	const remapped = decorateMenus([
		{ id: 'action://record/pause', label: 'Pause recording', onClick: () => undefined },
	], { shortcuts: { 'action://playback/play': ['Alt+P'] } });
	assert.equal(remapped[0]?.shortcut, 'Alt+P');
});

test('X stops at the audible position and collapses the time selection into an editing cursor', async () => {
	const fixture = createTransportFixture();
	fixture.setPlaybackState({ state: 'playing' });
	fixture.setPositionFrame(12_345);
	await fixture.service.handleTransport('play-stop-select');
	assert.deepEqual(fixture.calls.seeks, [12_345]);
	assert.deepEqual(fixture.calls.exactSelections, [[12_345, 12_345]]);
	assert.deepEqual(fixture.calls.exactSelectionDetails, [{ trackIds: ['track'], clipIds: [], frequencyRange: null }]);
	assert.deepEqual(fixture.calls.selections, [], 'the grid-snapped selection setter must not move the stop point');
	assert.equal(fixture.calls.commits.length, 0);
});

test('X starts ordinary playback when stopped', async () => {
	const fixture = createTransportFixture();
	await fixture.service.handleTransport('play-stop-select');
	assert.equal(fixture.calls.plays, 1);
	assert.deepEqual(fixture.calls.selections, []);
});

test('X stops paused playback and retains its exact audible cursor position', async () => {
	const fixture = createTransportFixture();
	fixture.setPlaybackState({ state: 'paused' });
	fixture.setPositionFrame(12_345);
	await fixture.service.handleTransport('play-stop-select');
	assert.equal(fixture.calls.plays, 0);
	assert.deepEqual(fixture.calls.seeks, [12_345]);
	assert.deepEqual(fixture.calls.exactSelections, [[12_345, 12_345]]);
});

test('loop from the cursor and loop to selection keep their independent exact bounds', async context => {
	const { controller, open } = await createClipboardCustody(context);
	const frameCount = 48_000;
	const project = createSoundscaperProject({ id: 'loop-cursor', sampleRate: 48_000,
		sources: [{ id: 'audio', kind: 'audio', storageKey: 'audio', sampleRate: 48_000, frameCount, channelCount: 1 }],
		tracks: [{ id: 'voice', type: 'audio', clipIds: ['take'] }],
		clips: [{ id: 'take', sourceId: 'audio', timelineStartFrame: 0, sourceStartFrame: 0, durationFrames: frameCount }],
	});
	await open(project, new Map([['audio', [new Float32Array(frameCount)]]]));
	const { timeline, transport } = controller.actions;
	timeline.setExactSelection(8_003, 16_007, { trackIds: ['voice'] });
	const selected = clipboardProject(controller.project).selection;
	assert.equal(transport.seek(40_009), 40_009);
	assert.deepEqual(transport.loopToSelection(), { enabled: true, startFrame: 8_003, endFrame: 16_007 });
	assert.deepEqual(transport.setLoopInOut(), { enabled: true, startFrame: 40_009, endFrame: frameCount });
	assert.deepEqual(clipboardProject(controller.project).selection, selected, 'the original range stays available for editing');
	assert.deepEqual(clipboardProject(controller.project).loop, { enabled: true, startFrame: 40_009, endFrame: frameCount });
	assert.equal(transport.seek(frameCount), frameCount);
	assert.throws(() => transport.setLoopInOut(), /time selection/iu);
	assert.deepEqual(clipboardProject(controller.project).loop, { enabled: true, startFrame: 40_009, endFrame: frameCount });
});

for (const promoted of [true, false]) test(`project-end transport ${promoted ? 'reaches promoted take audio' : 'keeps the guide end for an unpromoted take'}`, async context => {
	const { controller, open } = await createClipboardCustody(context);
	const sampleRate = 48_000, frameCount = 4_800, startSample = 14_400, endSample = 19_200;
	const compEnd = 18_003;
	const project = createSoundscaperProject({ id: `transport-take-${String(promoted)}`, sampleRate,
		sources: [{ id: 'pcm', kind: 'audio', storageKey: 'pcm', sampleRate, frameCount, channelCount: 1 }],
		tracks: [{ id: 'voice', type: 'audio', clipIds: [] }, { id: 'guide', type: 'audio', clipIds: ['ordinary'] }],
		clips: [{ id: 'ordinary', sourceId: 'pcm', timelineStartFrame: 0, sourceStartFrame: 0, durationFrames: frameCount }],
		sequences: [{ id: 'main', trackIds: ['voice', 'guide'] }], primarySequenceId: 'main',
		takeGroups: [{ id: 'takes', sequenceId: 'main', trackId: 'voice', startSample, endSample,
			laneOrder: ['lane'], lanes: [{ id: 'lane' }],
			takes: [{ id: 'take', laneId: 'lane', sourceId: 'pcm', startSample, endSample, sourceStartSample: 0 }],
			compRegions: promoted ? [{ id: 'comp', takeId: 'take', startSample, endSample: compEnd }] : [] }],
	});
	await open(project, new Map([['pcm', [new Float32Array(frameCount)]]]));
	const { timeline, transport } = controller.actions;
	timeline.selectAll();
	const selected = clipboardProject(controller.project).selection;
	assert.equal(selected.endFrame, endSample, 'selection still covers the full editable take');
	const expectedEnd = promoted ? compEnd : frameCount;
	assert.equal(await transport.jumpEnd(), expectedEnd);
	const cursor = promoted ? 16_807 : 2_403;
	assert.equal(transport.seek(cursor), cursor);
	assert.deepEqual(transport.setLoopInOut(), { enabled: true, startFrame: cursor, endFrame: expectedEnd });
	assert.deepEqual(clipboardProject(controller.project).selection, selected);
	assert.deepEqual(clipboardProject(controller.project).loop, { enabled: true, startFrame: cursor, endFrame: expectedEnd });
});

test('cut preview prepares the selected gap without editing the document or its loop', async () => {
	const fixture = createTransportFixture();
	const previews: unknown[] = [];
	Object.assign(fixture.engine, { playCutPreview: async (selection: unknown) => { previews.push(selection); } });
	const before = structuredClone(fixture.project());
	await fixture.service.handleTransport('cut-preview');
	assert.deepEqual(previews, [{ startFrame: 10, endFrame: 30, trackIds: ['track'] }]);
	assert.equal(fixture.calls.begins.length, 1);
	assert.deepEqual(fixture.project(), before);
	assert.deepEqual(fixture.calls.commits, []);
	assert.deepEqual(fixture.calls.selections, []);
	assert.deepEqual(fixture.calls.loops, []);
});

test('cut preview requires a nonempty time selection and refuses recording', async () => {
	const fixture = createTransportFixture();
	fixture.setProject({ ...fixture.project(), selection: null });
	await assert.rejects(fixture.service.handleTransport('cut-preview'), /Select time/u);
	fixture.state.recorder = {};
	await fixture.service.handleTransport('cut-preview');
	assert.equal(fixture.calls.begins.length, 0);
});

for (const playbackState of ['playing', 'paused']) {
	test(`P ${playbackState === 'playing' ? 'pauses' : 'resumes'} a cut audition even when the stored speed slider is non-neutral`, async () => {
		const fixture = createTransportFixture();
		fixture.state.playAtSpeedRate = 1.5;
		fixture.setPlaybackState({ state: playbackState, cutPreview: true });
		await fixture.service.handleTransport('play');
		assert.equal(fixture.calls.playAtSpeed.length, 0);
		assert.equal(fixture.calls.pauses, playbackState === 'playing' ? 1 : 0);
		assert.equal(fixture.calls.plays, playbackState === 'paused' ? 1 : 0);
	});
}

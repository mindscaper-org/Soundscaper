/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { AudioEditorCommand } from '../src/common/editor/commands/protocol.ts';
import {
	preparePasteCommand,
	prepareRangeDeleteCommand,
	prepareRangeReplacementCommand,
} from '../src/common/editor/commands.js';
import { prepareThreePointEditCommand } from '../src/common/editor/commands/three-point-edit-runtime.js';
import { createEffect } from '../src/common/editor/effects.js';
import { createDefaultMixerGraphV21 } from '../src/common/editor/mixer-graph-v21.ts';
import {
	createAudioClip,
	createAudioSource,
	createAudioTrack,
} from '../src/common/editor/project-media-factory.ts';
import {
	applySoundscaperProjectCommand,
	soundscaperProjectForCommandConsumers,
} from '../src/soundscaper/editor-project-commands.ts';
import {
	preserveAutomationLanesAfterInheritedCommand,
	preserveGlobalAutomationAfterReplacementBatch,
} from '../src/soundscaper/editor-automation-edit-preservation.ts';
import {
	createSoundscaperProjectHistory,
	executeSoundscaperProjectCommand,
	undoSoundscaperProjectCommand,
} from '../src/soundscaper/editor-project-history.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

const NOW = '2026-08-14T13:00:00.000Z';

test('track ripple transforms only addressed track lanes through the exact interval map', () => {
	const project = fixture();
	const result = applySoundscaperProjectCommand(project, rippleCommand(project, ['voice']));

	assert.deepEqual(positions(result, 'voice-gain'), [0, 20, 60]);
	assert.deepEqual(lane(result, 'music-gain'), lane(project, 'music-gain'));
	assert.deepEqual(lane(result, 'master-gain'), lane(project, 'master-gain'));
});

test('visibly all-track ripple transforms master authority as one common interval map', () => {
	const project = fixture();
	const result = applySoundscaperProjectCommand(project, rippleCommand(project, ['voice', 'music']));

	assert.deepEqual(positions(result, 'voice-gain'), [0, 20, 60]);
	assert.deepEqual(positions(result, 'music-gain'), [0, 20, 60]);
	assert.deepEqual(positions(result, 'master-gain'), [0, 20, 60]);
});

test('a ripple range collapsed by the video grid leaves audio and master automation untouched', () => {
	const source = createAudioSource({ id: 'voice-source', frameCount: 48_000, channelCount: 1 });
	const project = createSoundscaperProject({ sampleRate: 48_000, sources: [source],
		tracks: [createAudioTrack({ id: 'voice', clipIds: ['voice-clip'] }), { id: 'picture', type: 'video', clipIds: [] }],
		clips: [createAudioClip({ id: 'voice-clip', sourceId: source.id, timelineStartFrame: 1_600, durationFrames: 100 })],
		sequences: [{ id: 'programme', rate: { num: 30, den: 1 }, trackIds: ['voice', 'picture'] }],
		primarySequenceId: 'programme', automationLanes: [stripLane('voice-gain', { kind: 'track', id: 'voice' }),
			stripLane('master-gain', { kind: 'master' })],
	});
	const command = prepareRangeDeleteCommand(soundscaperProjectForCommandConsumers(project), {
		startFrame: 0, endFrame: 1, trackIds: ['voice', 'picture'], rippleMode: 'track',
	});
	const result = applySoundscaperProjectCommand(project, command);
	assert.deepEqual(result.clips, project.clips);
	assert.deepEqual(result.automationLanes, project.automationLanes);
	const insert = prepareThreePointEditCommand(soundscaperProjectForCommandConsumers(project), {
		mode: 'insert', startFrame: 0, endFrame: 1,
		placements: [{ trackId: 'voice', clipId: 'inserted', sourceId: source.id, sourceIn: 0, sourceCount: 1 }],
	}, stableIds());
	const inserted = applySoundscaperProjectCommand(project, insert);
	assert.equal(inserted.clips.find(clip => clip.id === 'voice-clip')?.timelineStartFrame, 1_601);
	assert.equal(lane(inserted, 'voice-gain').points.at(-1)?.position, 101);
});

test('range replacement discards its old automation interval and holds across new material', () => {
	const project = fixture();
	const command = prepareRangeReplacementCommand(
		soundscaperProjectForCommandConsumers(project),
		{
			trackId: 'voice', startFrame: 20, endFrame: 60,
			source: { name: 'processed.wav', storageKey: 'processed', frameCount: 20, channelCount: 2 },
		},
		stableIds('replacement-source', 'replacement-clip'),
	) as AudioEditorCommand;
	const result = applySoundscaperProjectCommand(project, command);

	assert.deepEqual(positions(result, 'voice-gain'), [0, 20, 40, 80]);
	assert.deepEqual(lane(result, 'voice-gain').segments.map(({ kind }) => kind), [
		'hold', 'hold', 'linear',
	]);
	assert.deepEqual(lane(result, 'music-gain'), lane(project, 'music-gain'));
});

test('nested range replacements move programme automation once and reuse the first plan', () => {
	const project = fixture();
	const document = soundscaperProjectForCommandConsumers(project);
	const replacements = ['voice', 'music'].map(trackId => prepareRangeReplacementCommand(document, {
		trackId, startFrame: 20, endFrame: 60,
		source: { name: 'processed.wav', storageKey: `${trackId}-processed`, frameCount: 20, channelCount: 2 },
	}, stableIds(`${trackId}-replacement-source`, `${trackId}-replacement-clip`)) as AudioEditorCommand);
	const flat = applySoundscaperProjectCommand(project, { type: 'batch', commands: replacements });
	assert.deepEqual(positions(flat, 'master-gain'), [0, 20, 40, 80]);
	const split = applySoundscaperProjectCommand(project, {
		type: 'batch', commands: replacements.map(command => ({ type: 'batch', commands: [command] })),
	});
	const wrapped = applySoundscaperProjectCommand(project, {
		type: 'batch', commands: [{ type: 'batch', commands: replacements }],
	});
	for (const result of [split, wrapped]) {
		assert.deepEqual(result.clips, flat.clips);
		for (const id of ['voice-gain', 'music-gain', 'master-gain']) assert.deepEqual(positions(result, id), positions(flat, id));
	}
	const edited = replacements.reduce((current, command) => applySoundscaperProjectCommand(current, command), project);
	let clipReads = 0;
	const observed = new Proxy(edited, { get(target, property, receiver) {
		if (property === 'clips') clipReads += 1;
		return Reflect.get(target, property, receiver);
	} });
	const programme = preserveGlobalAutomationAfterReplacementBatch(project, observed, { type: 'batch', commands: replacements });
	assert.equal(clipReads, 4);
	assert.deepEqual(positions(programme as typeof flat, 'master-gain'), positions(flat, 'master-gain'));
});

test('programme automation projects the edited clips once for a large replacement batch', () => {
	const source = createAudioSource({ id: 'opening-audio', frameCount: 100, channelCount: 1 });
	const trackIds = Array.from({ length: 24 }, (_, index) => `track-${index}`);
	const project = createSoundscaperProject({
		id: 'programme-batch', now: NOW, sources: [source],
		tracks: trackIds.map(id => createAudioTrack({ id, clipIds: [`${id}-opening`] })),
		clips: trackIds.map(id => createAudioClip({
			id: `${id}-opening`, sourceId: source.id, timelineStartFrame: 0, durationFrames: 100,
		})),
		sequences: [{ id: 'programme', trackIds }], primarySequenceId: 'programme',
		automationLanes: [stripLane('master-gain', { kind: 'master' })],
	});
	const document = soundscaperProjectForCommandConsumers(project);
	const commands = trackIds.map(trackId => prepareRangeReplacementCommand(document, {
		trackId, startFrame: 20, endFrame: 60,
		source: { name: 'processed.wav', storageKey: `${trackId}-processed`, frameCount: 20, channelCount: 1 },
	}, stableIds(`${trackId}-result`, `${trackId}-replacement`, `${trackId}-tail`)) as AudioEditorCommand);
	const batch = { type: 'batch', commands } as const;
	const fullEdit = applySoundscaperProjectCommand(project, batch);
	const edited = commands.reduce((current, command) => applySoundscaperProjectCommand(current, command), project);
	let clipReads = 0;
	const observed = new Proxy(edited, { get(target, property, receiver) {
		if (property === 'clips') clipReads += 1;
		return Reflect.get(target, property, receiver);
	} });
	const programme = preserveGlobalAutomationAfterReplacementBatch(project, observed, batch);
	assert.equal(clipReads, 4);
	assert.deepEqual(programme.clips, fullEdit.clips);
	assert.deepEqual(positions(fullEdit, 'master-gain'), [0, 20, 40, 80]);
	assert.deepEqual(programme.automationLanes, fullEdit.automationLanes);
	assert.equal(fullEdit.clips.filter(clip => clip.id.endsWith('-replacement') && clip.durationFrames === 20).length, 24);
});

test('replacement skips geometry planning when it has no applicable automation lanes', () => {
	const original = fixture();
	const project = createSoundscaperProject({ ...original,
		automationLanes: original.automationLanes.filter(({ id }) => id !== 'master-gain') });
	const command = prepareRangeReplacementCommand(soundscaperProjectForCommandConsumers(project), {
		trackId: 'voice', startFrame: 20, endFrame: 60,
		source: { name: 'processed.wav', storageKey: 'processed', frameCount: 20, channelCount: 2 },
	}, stableIds('replacement-source', 'replacement-clip')) as AudioEditorCommand;
	const edited = applySoundscaperProjectCommand(project, command);
	let geometryReads = 0;
	const observe = (snapshot: typeof edited) => new Proxy(snapshot, {
		get(target, property, receiver) {
			if (property === 'clips') geometryReads += 1;
			return Reflect.get(target, property, receiver);
		},
	});
	const noLanes = { ...edited, automationLanes: [] };
	const lanes = preserveAutomationLanesAfterInheritedCommand(project, observe(noLanes), command, noLanes.automationLanes);
	const trackReads = geometryReads;
	const trackOnly = observe(edited);
	const result = preserveGlobalAutomationAfterReplacementBatch(project, trackOnly, { type: 'batch', commands: [command] });
	assert.deepEqual([trackReads, geometryReads - trackReads], [0, 0]);
	assert.strictEqual(lanes, noLanes.automationLanes);
	assert.strictEqual(result, trackOnly);
});

test('insert paste opens only target-track automation and carries no strip lanes from clipboard', () => {
	const project = fixture();
	const command = preparePasteCommand({
		schemaVersion: 2, sampleRate: 48_000, durationFrames: 20,
		tracks: [{
			sourceTrackId: 'voice', sourceTrackName: 'Voice', sourceTrackType: 'audio',
			sourceLaneGroupId: null, clips: [],
		}],
	}, {
		atFrame: 50, mode: 'insert-track',
		project: soundscaperProjectForCommandConsumers(project),
	}, stableIds()) as AudioEditorCommand;
	const result = applySoundscaperProjectCommand(project, command);

	assert.deepEqual(positions(result, 'voice-gain'), [0, 50, 70, 120]);
	assert.deepEqual(lane(result, 'music-gain'), lane(project, 'music-gain'));
	assert.equal(result.automationLanes.length, project.automationLanes.length);
});

test('all-track paste and three-point insert open the same track and master automation span', () => {
	const source = createAudioSource({ id: 'insert-source', frameCount: 20, channelCount: 2 });
	const project = createSoundscaperProject({ ...fixture(), sources: [source] });
	const document = soundscaperProjectForCommandConsumers(project);
	const paste = preparePasteCommand({
		schemaVersion: 2, sampleRate: 48_000, durationFrames: 20,
		tracks: [{ sourceTrackId: 'voice', sourceTrackName: 'Voice', sourceTrackType: 'audio', sourceLaneGroupId: null, clips: [] }],
	}, { atFrame: 50, mode: 'insert-all', project: document }, stableIds()) as AudioEditorCommand;
	const insert = prepareThreePointEditCommand(document, {
		mode: 'insert', startFrame: 50, endFrame: 70,
		placements: [{ trackId: 'voice', clipId: 'inserted', sourceId: source.id, sourceIn: 0, sourceCount: 20 }],
	}, stableIds()) as AudioEditorCommand;
	for (const command of [paste, insert]) {
		const result = applySoundscaperProjectCommand(project, command);
		for (const id of ['voice-gain', 'music-gain', 'master-gain']) {
			assert.deepEqual(positions(result, id), [0, 50, 70, 120], `${command.type}: ${id}`);
		}
	}
});

for (const mode of ['insert-track', 'insert-all'] as const) test(`${mode} paste ripples automation on an empty addressed track`, () => {
	const original = fixture();
	const source = createAudioSource({ id: 'voice-source', frameCount: 100, channelCount: 1 });
	const project = createSoundscaperProject({ ...original, sources: [source],
		clips: [createAudioClip({ id: 'voice-clip', sourceId: source.id, timelineStartFrame: 60, durationFrames: 20 })],
		tracks: [createAudioTrack({ id: 'voice', clipIds: ['voice-clip'] }), original.tracks[1]!],
	});
	const paste = preparePasteCommand({ schemaVersion: 2, sampleRate: 48_000, durationFrames: 20,
		tracks: ['voice', 'music'].map(sourceTrackId => ({ sourceTrackId, sourceTrackName: sourceTrackId,
			sourceTrackType: 'audio', sourceLaneGroupId: null, clips: [] })),
	}, { atFrame: 50, mode, project: soundscaperProjectForCommandConsumers(project) }, stableIds());
	const result = applySoundscaperProjectCommand(project, paste);
	assert.equal(result.clips.find(clip => clip.id === 'voice-clip')?.timelineStartFrame, 80);
	assert.equal(lane(result, 'voice-gain').points.at(-1)?.position, 120);
	assert.equal(lane(result, 'music-gain').points.at(-1)?.position, 120);
	assert.equal(lane(result, 'master-gain').points.at(-1)?.position, mode === 'insert-all' ? 120 : 100);
});

test('fixed-position rendered replacement leaves later automation at the same frame', () => {
	const source = createAudioSource({
		id: 'voice-source', frameCount: 100, channelCount: 1,
		sampleRate: 48_000, originalSampleRate: 48_000,
	});
	const project = createSoundscaperProject({
		id: 'fixed-replacement', title: 'Fixed replacement', now: NOW,
		sources: [source],
		clips: [
			createAudioClip({ id: 'voice-clip', sourceId: source.id,
				timelineStartFrame: 10, sourceStartFrame: 0, sourceDurationFrames: 4, durationFrames: 4 }),
			createAudioClip({ id: 'later-clip', sourceId: source.id,
				timelineStartFrame: 20, sourceStartFrame: 4, sourceDurationFrames: 4, durationFrames: 4 }),
		],
		tracks: [createAudioTrack({ id: 'voice', name: 'Voice', clipIds: ['voice-clip', 'later-clip'] })],
		sequences: [{ id: 'main-sequence', trackIds: ['voice'] }],
		primarySequenceId: 'main-sequence',
		automationLanes: [stripLane('voice-gain', { kind: 'track', id: 'voice' })],
	});
	const replacement = {
		type: 'clip/render-replace-many',
		entries: [{ clipId: 'voice-clip', source: {
			id: 'joined-source', name: 'Joined', storageKey: 'joined-source',
			frameCount: 6, channelCount: 1, sampleRate: 48_000,
			originalSampleRate: 48_000,
		} }],
	} as const;
	const result = applySoundscaperProjectCommand(project, { ...replacement, rippleMode: 'none' });

	assert.deepEqual(lane(result, 'voice-gain'), lane(project, 'voice-gain'));
	assert.equal(result.clips.find(({ id }) => id === 'later-clip')?.timelineStartFrame, 20);
	const rippled = applySoundscaperProjectCommand(project, { ...replacement, rippleMode: 'track' });
	assert.equal(rippled.clips.find(({ id }) => id === 'later-clip')?.timelineStartFrame, 22);
	assert.equal(lane(rippled, 'voice-gain').points.at(-1)?.position, 102);
	const defaultRipple = applySoundscaperProjectCommand(project, replacement);
	assert.deepEqual(defaultRipple.clips, rippled.clips);
	assert.deepEqual(defaultRipple.automationLanes, rippled.automationLanes);
});

test('multiple rendered replacements ripple automation by each actual change in duration', () => {
	const source = createAudioSource({ id: 'voice-source', frameCount: 100, channelCount: 1 });
	const clips = [10, 20, 30].map((timelineStartFrame, index) => createAudioClip({
		id: `clip-${String(index)}`, sourceId: source.id, timelineStartFrame, sourceDurationFrames: 4, durationFrames: 4,
	}));
	const project = createSoundscaperProject({ id: 'multi-replacement', now: NOW, sources: [source], clips,
		tracks: [createAudioTrack({ id: 'voice', clipIds: clips.map(({ id }) => id) })],
		automationLanes: [stripLane('voice-gain', { kind: 'track', id: 'voice' })],
	});
	const entries = clips.slice(0, 2).map(({ id }) => ({ clipId: id, source: {
		id: `${id}-render`, name: 'Rendered', storageKey: `${id}-render`, frameCount: 6, channelCount: 1, sampleRate: 48_000,
	} }));
	for (const ordered of [entries, [...entries].reverse()]) {
		const result = applySoundscaperProjectCommand(project, { type: 'clip/render-replace-many', entries: ordered, rippleMode: 'track' });
		assert.deepEqual(result.clips.map(clip => clip.timelineStartFrame), [10, 22, 34]);
		assert.equal(lane(result, 'voice-gain').points.at(-1)?.position, 104);
	}
});

test('a rounded group replacement uses the suffix ripple applied to the clips', () => {
	const source = createAudioSource({ id: 'group-source', frameCount: 100, channelCount: 1 });
	const clips = [[10, 3], [11, 4], [30, 4]].map(([timelineStartFrame, durationFrames], index) => createAudioClip({
		id: `clip-${String(index)}`, sourceId: source.id, timelineStartFrame, durationFrames, sourceDurationFrames: durationFrames,
	}));
	const project = createSoundscaperProject({ id: 'group-replacement', now: NOW, sources: [source], clips,
		tracks: [createAudioTrack({ id: 'voice', clipIds: clips.map(({ id }) => id) })],
		automationLanes: [stripLane('voice-gain', { kind: 'track', id: 'voice' })],
	});
	const grouped = applySoundscaperProjectCommand(project, { type: 'clip/group', clipIds: ['clip-0', 'clip-1'], groupId: 'group' });
	const result = applySoundscaperProjectCommand(grouped, { type: 'clip/render-replace-many', rippleMode: 'track', entries: [{
		clipId: 'clip-0', source: { id: 'rendered', name: 'Rendered', storageKey: 'rendered', frameCount: 2, channelCount: 1, sampleRate: 48_000 },
	}] });
	assert.deepEqual(result.clips.map(clip => [clip.timelineStartFrame, clip.durationFrames]), [[10, 2], [11, 3], [28, 4]]);
	assert.equal(lane(result, 'voice-gain').points.at(-1)?.position, 98);
});

test('input edits preserve frozen authority verbatim so freshness classification can report stale', () => {
	const digest = 'ab'.repeat(32);
	const derived = createAudioSource({
		id: 'voice-freeze', name: 'Voice freeze', storageKey: 'derived:voice-freeze',
		contentSha256: digest, frameCount: 100, channelCount: 2,
		sampleRate: 48_000, originalSampleRate: 48_000,
		sampleFormat: 'float32', chunkFrames: 65_536,
	});
	const live = createAudioSource({
		id: 'voice-source', name: 'Voice source', storageKey: 'voice-source',
		contentSha256: 'cd'.repeat(32), frameCount: 100, channelCount: 2,
		sampleRate: 48_000, originalSampleRate: 48_000,
		sampleFormat: 'float32', chunkFrames: 65_536,
	});
	const clip = createAudioClip({
		id: 'voice-clip', sourceId: 'voice-source', title: 'Voice',
		timelineStartFrame: 0, sourceStartFrame: 0,
		sourceDurationFrames: 100, durationFrames: 100,
	});
	const frozenTrack = createAudioTrack({
		id: 'voice', name: 'Voice', clipIds: ['voice-clip'], audioFreeze: {
			schemaVersion: 1, derivedSourceId: 'voice-freeze',
			inputDigestSha256: digest, rackDigestSha256: digest,
			automationDigestSha256: digest, freshnessDigestSha256: digest,
			renderStartFrame: 0, renderFrameCount: 100,
			capturePosition: 'post-insert-pre-strip',
		},
	});
	const project = createSoundscaperProject({
		id: 'frozen-edit', title: 'Frozen edit', now: NOW,
		sources: [live, derived], clips: [clip], tracks: [frozenTrack],
		sequences: [{ id: 'main-sequence', trackIds: ['voice'] }],
		primarySequenceId: 'main-sequence',
		automationLanes: [stripLane('voice-gain', { kind: 'track', id: 'voice' })],
	});
	const before = (project.tracks[0] as Readonly<Record<string, unknown>>).audioFreeze;
	const result = applySoundscaperProjectCommand(project, rippleCommand(project, ['voice']));

	assert.deepEqual((result.tracks[0] as Readonly<Record<string, unknown>>).audioFreeze, before);
	assert.deepEqual(positions(result as ReturnType<typeof fixture>, 'voice-gain'), [0, 20, 60]);
});

test('clip ripple removal uses the removed clip interval while ordinary clip geometry stays lane-neutral', () => {
	const source = createAudioSource({
		id: 'source', name: 'Source', storageKey: 'source', contentSha256: 'ef'.repeat(32),
		frameCount: 200, channelCount: 2, sampleRate: 48_000, originalSampleRate: 48_000,
		sampleFormat: 'float32', chunkFrames: 65_536,
	});
	const removedClip = createAudioClip({
		id: 'removed', sourceId: 'source', title: 'Removed', timelineStartFrame: 20,
		sourceStartFrame: 0, sourceDurationFrames: 40, durationFrames: 40,
	});
	const laterClip = createAudioClip({
		id: 'later', sourceId: 'source', title: 'Later', timelineStartFrame: 100,
		sourceStartFrame: 40, sourceDurationFrames: 40, durationFrames: 40,
	});
	const project = createSoundscaperProject({
		id: 'clip-ripple', title: 'Clip ripple', now: NOW,
		sources: [source], clips: [removedClip, laterClip],
		tracks: [createAudioTrack({
			id: 'voice', name: 'Voice', clipIds: ['removed', 'later'],
		})],
		sequences: [{ id: 'main-sequence', trackIds: ['voice'] }],
		primarySequenceId: 'main-sequence',
		automationLanes: [stripLane('voice-gain', { kind: 'track', id: 'voice' })],
	});
	const result = applySoundscaperProjectCommand(project, {
		type: 'clip/remove-many', clipIds: ['removed'], rippleMode: 'track',
	});

	assert.deepEqual(positions(result as ReturnType<typeof fixture>, 'voice-gain'), [0, 20, 60]);
	assert.equal(result.clips.find(({ id }) => id === 'later')?.timelineStartFrame, 60);
});

test('effect removal atomically removes its lane while reorder preserves it byte-for-byte', () => {
	const project = effectFixture();
	const reordered = applySoundscaperProjectCommand(project, {
		type: 'effect/reorder', scope: 'track', trackId: 'voice', effectId: 'filter', toIndex: 0,
	});
	assert.deepEqual(lane(reordered, 'filter-frequency'), lane(project, 'filter-frequency'));

	const removed = applySoundscaperProjectCommand(reordered, {
		type: 'effect/remove', scope: 'track', trackId: 'voice', effectId: 'filter',
	});
	assert.equal(removed.automationLanes.some(({ id }) => id === 'filter-frequency'), false);
	const removedSidechain = applySoundscaperProjectCommand(removed, {
		type: 'effect/remove', scope: 'track', trackId: 'voice', effectId: 'limiter',
	});
	assert.equal(removedSidechain.mixer.edges.some(({ id }) => id === 'music-duck'), false);
});

test('updating an effect type removes unavailable lanes and undo restores them', () => {
	const effects = [createEffect('highpass', { id: 'low-cut' }), createEffect('lowpass', { id: 'high-cut' })];
	const project = createSoundscaperProject({
		...fixture(), tracks: [createAudioTrack({ id: 'voice', effects }), createAudioTrack({ id: 'music' })],
		automationLanes: effects.map(({ id }) => ({
			id: `${id}-frequency`, timebase: 'absolute-samples', segments: [],
			address: {
				kind: 'effect', strip: { kind: 'track', id: 'voice' },
				effectId: id, parameterId: 'frequency',
			},
			points: [{ id: `${id}-point`, position: 0, value: 1_000 }],
		})),
	});
	const edited = executeSoundscaperProjectCommand(createSoundscaperProjectHistory(project), {
		type: 'effect/update', scope: 'track', trackId: 'voice', effectId: 'low-cut',
		changes: { type: 'compressor' },
	}, { now: NOW });
	assert.deepEqual(edited.present.automationLanes, [lane(project, 'high-cut-frequency')]);
	assert.notDeepEqual(edited.present.tracks, project.tracks);
	const undone = undoSoundscaperProjectCommand(edited, { now: NOW });
	assert.deepEqual(undone.present.tracks, project.tracks);
	assert.deepEqual(undone.present.automationLanes, project.automationLanes);
});

test('mixer graph replacement drops lanes owned by removed edges in the same revision', () => {
	const project = edgeFixture();
	const candidate = {
		...project.mixer,
		edges: project.mixer.edges.filter(({ id }) => id !== 'voice-reverb'),
	};
	const result = applySoundscaperProjectCommand(project, {
		type: 'mixer-graph/set',
		expected: project.mixer as unknown as Readonly<Record<string, unknown>>,
		mixer: candidate as unknown as Readonly<Record<string, unknown>>,
	});

	assert.equal(result.automationLanes.some(({ id }) => id === 'reverb-level'), false);
	assert.equal(result.mixer.edges.some(({ id }) => id === 'voice-reverb'), false);
});

function fixture() {
	return createSoundscaperProject({
		id: 'automation-edit-preservation', title: 'Automation edit preservation', now: NOW,
		tracks: [
			createAudioTrack({ id: 'voice', name: 'Voice', clipIds: [] }),
			createAudioTrack({ id: 'music', name: 'Music', clipIds: [] }),
		],
		sequences: [{ id: 'main-sequence', trackIds: ['voice', 'music'] }],
		primarySequenceId: 'main-sequence',
		automationLanes: [
			stripLane('voice-gain', { kind: 'track', id: 'voice' }),
			stripLane('music-gain', { kind: 'track', id: 'music' }),
			stripLane('master-gain', { kind: 'master' }),
		],
	});
}

function effectFixture() {
	const limiter = createEffect('limiter', { id: 'limiter' });
	const filter = createEffect('highpass', { id: 'filter' });
	const tracks = [
		createAudioTrack({
			id: 'voice', name: 'Voice', clipIds: [], effects: [limiter, filter],
		}),
		createAudioTrack({ id: 'music', name: 'Music', clipIds: [] }),
	];
	const baseMixer = createDefaultMixerGraphV21([{ id: 'voice' }, { id: 'music' }]);
	return createSoundscaperProject({
		id: 'effect-preservation', title: 'Effect preservation', now: NOW,
		tracks,
		sequences: [{ id: 'main-sequence', trackIds: ['voice', 'music'] }],
		primarySequenceId: 'main-sequence',
		mixer: {
			...baseMixer,
			edges: [...baseMixer.edges, {
				id: 'music-duck', kind: 'sidechain',
				source: { kind: 'track', id: 'music' },
				destination: {
					kind: 'effect-sidechain', strip: { kind: 'track', id: 'voice' }, effectId: 'limiter',
				},
				position: 'post-fader', level: 1, enabled: true, channelMap: [],
			}],
		},
		automationLanes: [{
			id: 'filter-frequency',
			address: {
				kind: 'effect', strip: { kind: 'track', id: 'voice' },
				effectId: 'filter', parameterId: 'frequency',
			},
			timebase: 'absolute-samples',
			points: [{ id: 'frequency', position: 0, value: 1_000 }], segments: [],
		}],
	});
}

function edgeFixture() {
	const base = fixture();
	const strip = {
		id: 'reverb', name: 'Reverb', color: '#4f87c8', gain: 1, pan: 0,
		mute: false, solo: false, collapsed: true, effectsActive: true,
		effects: [], channelCount: 2,
	};
	const edge = {
		id: 'voice-reverb', kind: 'send' as const,
		source: { kind: 'track' as const, id: 'voice' },
		destination: { kind: 'mixer-node' as const, id: 'reverb' },
		position: 'post-fader' as const, level: 0.5, enabled: true, channelMap: [],
	};
	const returnEdge = {
		id: 'reverb-master', kind: 'assignment' as const,
		source: { kind: 'mixer-node' as const, id: 'reverb' },
		destination: { kind: 'master' as const },
		position: 'post-fader' as const, level: 1, enabled: true, channelMap: [],
	};
	return createSoundscaperProject({
		...base,
		mixer: {
			...base.mixer, sends: [strip], edges: [...base.mixer.edges, edge, returnEdge],
		},
		automationLanes: [...base.automationLanes, {
			id: 'reverb-level',
			address: { kind: 'edge', edgeId: 'voice-reverb', parameterId: 'level' },
			timebase: 'absolute-samples', points: [{ id: 'level', position: 0, value: 0.5 }], segments: [],
		}],
	});
}

function stripLane(id: string, strip: Readonly<Record<string, unknown>>) {
	return {
		id,
		address: { kind: 'strip', strip, parameterId: 'gain' },
		timebase: 'absolute-samples',
		points: [
			{ id: `${id}-start`, position: 0, value: 0.5 },
			{ id: `${id}-jump`, position: 50, value: 0.75 },
			{ id: `${id}-end`, position: 100, value: 1 },
		],
		segments: [{ kind: 'hold' }, { kind: 'linear' }],
	};
}

function lane(project: ReturnType<typeof fixture>, id: string) {
	const value = project.automationLanes.find((candidate) => candidate.id === id);
	assert.ok(value);
	return value;
}

function positions(project: ReturnType<typeof fixture>, id: string): readonly unknown[] {
	return lane(project, id).points.map(({ position }) => position);
}

function rippleCommand(
	project: ReturnType<typeof createSoundscaperProject>,
	trackIds: readonly string[],
): AudioEditorCommand {
	return prepareRangeDeleteCommand(soundscaperProjectForCommandConsumers(project), {
		startFrame: 20, endFrame: 60, trackIds, rippleMode: 'track',
	}, () => 'unused') as AudioEditorCommand;
}

function stableIds(...values: string[]): (prefix?: string) => string {
	let index = 0;
	return (prefix = 'id') => values[index++] ?? `${prefix}-${String(index)}`;
}

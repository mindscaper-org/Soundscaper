/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { AudioEditorCommand } from '../src/common/editor/commands/protocol.ts';
import { prepareRangeReplacementCommand } from '../src/common/editor/commands/range-runtime.js';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { preserveGlobalAutomationAfterReplacementBatch } from '../src/soundscaper/editor-automation-edit-preservation.ts';
import { applySoundscaperProjectCommand, soundscaperProjectForCommandConsumers } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('programme automation compares large replacement batches without serializing interval maps', context => {
	const source = createAudioSource({ id: 'opening-audio', frameCount: 100, channelCount: 1 });
	const trackIds = createFixtureArray(24, (index) => `track-${index}`);
	const project = createSoundscaperProject({
		id: 'programme-batch', now: '2026-08-14T13:00:00.000Z', sources: [source],
		tracks: trackIds.map(id => createAudioTrack({ id, clipIds: [`${id}-opening`] })),
		clips: trackIds.map(id => createAudioClip({
			id: `${id}-opening`, sourceId: source.id, timelineStartFrame: 0, durationFrames: 100,
		})),
		sequences: [{ id: 'programme', trackIds }], primarySequenceId: 'programme',
		automationLanes: [{
			id: 'master-gain', timebase: 'absolute-samples',
			address: { kind: 'strip', strip: { kind: 'master' }, parameterId: 'gain' },
			points: [
				{ id: 'start', position: 0, value: 0.5 },
				{ id: 'step', position: 50, value: 0.75 },
				{ id: 'end', position: 100, value: 1 },
			],
			segments: [{ kind: 'hold' }, { kind: 'linear' }],
		}],
	});
	const document = soundscaperProjectForCommandConsumers(project);
	const commands = trackIds.map(trackId => prepareRangeReplacementCommand(document, {
		trackId, startFrame: 20, endFrame: 60,
		source: { name: 'processed.wav', storageKey: `${trackId}-processed`, frameCount: 20, channelCount: 1 },
	}, stableIds(`${trackId}-result`, `${trackId}-replacement`, `${trackId}-tail`)) as AudioEditorCommand);
	const batch = { type: 'batch', commands } as const;
	const stringify = JSON.stringify;
	let serializedMaps = 0;
	let serializedBytes = 0;
	const observe = context.mock.method(JSON, 'stringify', (value: unknown, ...options: unknown[]): unknown => {
		const result: unknown = Reflect.apply(stringify, JSON, [value, ...options]);
		if (typeof result === 'string' && Array.isArray(value) && value[0] && typeof value[0] === 'object'
			&& Object.hasOwn(value[0], 'insertedDurationFrames') && new Error().stack?.includes('at commonEditSeries')) {
			serializedMaps += 1;
			serializedBytes += Buffer.byteLength(result);
		}
		return result;
	});
	let fullEdit;
	try { fullEdit = applySoundscaperProjectCommand(project, batch); }
	finally { observe.mock.restore(); }
	const edited = commands.reduce((current, command) => applySoundscaperProjectCommand(current, command), project);
	let clipReads = 0;
	const observed = new Proxy(edited, { get(target, property, receiver) {
		if (property === 'clips') clipReads += 1;
		return Reflect.get(target, property, receiver);
	} });
	const programme = preserveGlobalAutomationAfterReplacementBatch(project, observed, batch);
	assert.equal(clipReads, 2, 'only the replacement query and final copy need the clip inventory');
	assert.deepEqual(programme.clips, fullEdit.clips);
	assert.deepEqual(fullEdit.automationLanes[0]?.points.map(({ position }) => position), [0, 20, 40, 80]);
	assert.deepEqual(programme.automationLanes, fullEdit.automationLanes);
	assert.equal(fullEdit.clips.filter(clip => clip.id.endsWith('-replacement') && clip.durationFrames === 20).length, 24);
	const secondTrack = trackIds[1]!;
	const incompatible = prepareRangeReplacementCommand(document, {
		trackId: secondTrack, startFrame: 20, endFrame: 60,
		source: { name: 'different.wav', storageKey: 'different-processed', frameCount: 21, channelCount: 1 },
	}, stableIds(`${secondTrack}-other-result`, `${secondTrack}-other-replacement`, `${secondTrack}-other-tail`)) as AudioEditorCommand;
	assert.throws(() => applySoundscaperProjectCommand(project, { type: 'batch', commands: [commands[0]!, incompatible, ...commands.slice(2)] }),
		/All-track automation cannot reconcile distinct sequence interval maps/u);
	assert.deepEqual(project.automationLanes[0]?.points.map(({ position }) => position), [0, 50, 100]);
	context.diagnostic(`${String(serializedMaps)} interval map serializations and ${String(serializedBytes)} serialized bytes`);
	assert.deepEqual({ serializedMaps, serializedBytes }, { serializedMaps: 0, serializedBytes: 0 });
});

function stableIds(...values: string[]): (prefix?: string) => string {
	let index = 0;
	return (prefix = 'id') => values[index++] ?? `${prefix}-${String(index)}`;
}

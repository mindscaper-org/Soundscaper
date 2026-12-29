/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createEffect } from '../src/common/editor/effects.js';
import { createNativePluginEffect } from '../src/common/editor/native-plugin-effect.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

void test('renaming a reopened project with only first-party inserts skips native rack scans', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, store } = fixture;
	const sampleRate = 48_000;
	const frames = 256;
	const source = createAudioSource({ id: 'dialogue-recording', sampleRate, frameCount: frames, channelCount: 1 });
	const clip = createAudioClip({ id: 'pickup', sourceId: source.id, durationFrames: frames });
	const tracks = createFixtureArray(64, (index) => createAudioTrack({ id: `dialogue-${String(index)}`,
		clipIds: index === 0 ? [clip.id] : [],
		effects: [createEffect('highpass', { id: `first-party-${String(index)}`, params: { frequency: 500 + index } })],
	}));
	const project = createSoundscaperProject({ id: 'native-rack-scope', title: 'Rough assembly', sampleRate,
		sources: [source], clips: [clip], tracks,
	});
	const pcm = createFixtureSamples(frames, (frame) => frame === 0 ? -0 : (frame % 23 - 9) / 64);
	await fixture.open(project, new Map([[source.id, [pcm]]]));
	const opening = clipboardProject(controller.project);
	const openingRender = await fixture.render(frames);
	const beforeHistory = controller.getSnapshot().history.undoEntries.length;
	const isArray = Array.isArray;
	let rackReads = 0;
	const observation = context.mock.method(Array, 'isArray', (value: unknown) => {
		const result = isArray(value);
		const effect: unknown = result ? value[0] : undefined;
		if (effect && typeof effect === 'object' && 'id' in effect && typeof effect.id === 'string'
			&& effect.id.startsWith('first-party-') && new Error().stack?.includes('at indexNativePluginRack')) rackReads++;
		return result;
	});
	try { await controller.actions.project.rename('Final assembly'); }
	finally { observation.mock.restore(); }
	const renamed = clipboardProject(controller.project);
	assert.equal(renamed.title, 'Final assembly');
	assert.equal(renamed.revision, opening.revision + 1);
	assert.equal(controller.getSnapshot().history.undoEntries.length, beforeHistory + 1);
	assert.deepEqual(renamed.tracks, opening.tracks);
	assert.deepEqual(renamed.clips, opening.clips);
	assert.deepEqual(renamed.mixer, opening.mixer);
	assert.deepEqual(renamed.nativePluginStates, []);
	assertPcmChannelsEqual(await fixture.render(frames), openingRender, 'exact first-party render after rename');
	assertPcmChannelsEqual(await readCustodyPcm(store, source), [pcm], 'exact stored recording');
	await controller.actions.edit.undo();
	assert.equal(clipboardProject(controller.project).title, opening.title);
	await controller.actions.edit.redo();
	assert.equal(clipboardProject(controller.project).title, renamed.title);

	const effect = createNativePluginEffect({ id: 'unbound-slot', params: { instanceId: 'unbound-instance', latencyFrames: 0 },
		context: { format: 'clap', stablePluginId: 'org.example.effect', binarySha256: 'b'.repeat(64) },
	});
	const beforeRefusal = clipboardProject(controller.project);
	await assert.rejects(async () => {
		await controller.actions.edit.commit({ type: 'effect/add', scope: 'track', trackId: tracks[0]!.id, effect: { ...effect } });
	}, /atomic native plug-in binding/iu);
	assert.deepEqual(clipboardProject(controller.project), beforeRefusal);
	assert.equal(rackReads, 0, 'a rename preserves the existing native rack topology');
});

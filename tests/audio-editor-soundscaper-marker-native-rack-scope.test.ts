/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createNativePluginEffect } from '../src/common/editor/native-plugin-effect.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;

function bypassedNativeEffect(id: string) {
	return createNativePluginEffect({
		id: `effect-${id}`, enabled: true, bypassed: true,
		params: { instanceId: id, latencyFrames: 0 },
		context: { format: 'clap', stablePluginId: 'org.example.dormant', binarySha256: 'b'.repeat(64) },
	});
}

void test('creating a marker on a reopened Scape skips unrelated native rack admission', async context => {
	const { controller, store, open, render } = await audioRenderCustody(context);
	const pcm = createFixtureSamples(64, (frame) => frame === 5 ? -0 : (frame % 9 - 4) / 16);
	const source = createAudioSource({ id: 'dialogue-source', sampleRate: SAMPLE_RATE, frameCount: pcm.length, channelCount: 1 });
	const clip = createAudioClip({ id: 'dialogue', sourceId: source.id, timelineStartFrame: 96, durationFrames: pcm.length });
	const voice = createAudioTrack({ id: 'voice', clipIds: [clip.id] });
	const guides = Array.from({ length: 6 }, (_, index) => createAudioTrack({
		id: `guide-${String(index)}`, effects: createFixtureArray(8, (insert) => (
			bypassedNativeEffect(`external-guide-${String(index)}-${String(insert)}`)
		)),
	}));
	const project = createSoundscaperProject({
		id: 'programme-marker-rack-scope', sampleRate: SAMPLE_RATE, sources: [source], clips: [clip], tracks: [voice, ...guides],
	});
	await open(project, new Map([[source.id, [pcm]]]));
	const original = clipboardProject(controller.project);
	const referencePcm = await render(192);
	assert.ok(referencePcm[0]?.slice(96, 160).some(sample => Math.abs(sample) > 0.1));
	let nativeRackAdmissions = 0;
	const set = Map.prototype.set;
	const observed = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
		if (typeof key === 'string' && key.startsWith('external-guide-') && new Error().stack?.includes('at indexNativePluginRack')) {
			nativeRackAdmissions++;
		}
		return set.call(this, key, value);
	});
	let manifestCopies = 0;
	const map = Array.prototype.map;
	const filter = Array.prototype.filter;
	Array.prototype.map = new Proxy(map, {
		apply(target, receiver: unknown, args) {
			if (new Error().stack?.includes('stripAudioFreezeRequirements')) manifestCopies++;
			return Reflect.apply(target, receiver, args) as unknown;
		},
	});
	Array.prototype.filter = new Proxy(filter, {
		apply(target, receiver: unknown, args) {
			if (new Error().stack?.includes('stripAudioFreezeRequirements')) manifestCopies++;
			return Reflect.apply(target, receiver, args) as unknown;
		},
	});
	try {
		assert.equal(controller.actions.timelineAnnotations.createMarkerAtPlayhead({
			id: 'entrance-cue', name: 'Dialogue entrance', positionFrame: 96,
		}), 'entrance-cue');
	} finally {
		Array.prototype.map = map;
		Array.prototype.filter = filter;
		observed.mock.restore();
	}

	const edited = clipboardProject(controller.project);
	assert.deepEqual(edited.timelineAnnotations, [{
		id: 'entrance-cue', name: 'Dialogue entrance', kind: 'marker', anchor: 'sample',
		positionFrame: 96, sequenceId: original.primarySequenceId, batchId: null, color: 'auto', opaqueExtensions: {},
	}]);
	assert.deepEqual(edited.tracks, original.tracks);
	assert.deepEqual(edited.mixer, original.mixer);
	assert.deepEqual(edited.clips, original.clips);
	assert.deepEqual(edited.featureRequirements.requirements.map(({ id }) => id), ['soundscaper.timeline-annotations']);
	assertPcmChannelsEqual(await render(192), referencePcm, 'unchanged programme mix');
	assertPcmChannelsEqual(await readCustodyPcm(store, source), [pcm], 'untouched stored PCM including signed zero');
	await controller.actions.edit.undo();
	assert.deepEqual(clipboardProject(controller.project).timelineAnnotations, original.timelineAnnotations);
	await controller.actions.edit.redo();
	assert.deepEqual(clipboardProject(controller.project).timelineAnnotations, edited.timelineAnnotations);
	assert.throws(() => controller.actions.edit.commit({
		type: 'effect/add', scope: 'track', trackId: voice.id, effect: { ...bypassedNativeEffect('unauthored-insert') },
	}), /atomic native plug-in binding/u);
	assert.deepEqual(clipboardProject(controller.project).tracks, original.tracks);
	context.diagnostic(`Unrelated native slots normalized while adding one marker: ${String(nativeRackAdmissions)}`);
	assert.equal(nativeRackAdmissions, 0);
	assert.equal(manifestCopies, 0, 'a command keeps manifests that have no Freeze requirements');
});

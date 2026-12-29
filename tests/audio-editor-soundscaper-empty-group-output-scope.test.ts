/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { MixerEdgeV21, MixerStripV21 } from '../src/common/editor/mixer-graph-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const RATE = 48_000;
const FRAMES = 256;

void test('removing an empty Auxiliary group skips classifying unrelated silent routes', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, store } = fixture;
	const guide = createAudioSource({ id: 'guide-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 2 });
	const clip = createAudioClip({ id: 'guide-clip', sourceId: guide.id, durationFrames: FRAMES });
	const tracks = createFixtureArray(64, (index) => createAudioTrack({ id: `guide-track-${String(index)}`,
		clipIds: index === 0 ? [clip.id] : [] }));
	const base = createSoundscaperProject({ id: 'empty-auxiliary-group', sampleRate: RATE, sources: [guide], clips: [clip], tracks });
	const group: MixerStripV21 = { id: 'empty-group', name: 'Empty group', color: '#808080', channelCount: 2,
		gain: 1, pan: 0, mute: false, solo: false, collapsed: false, effectsActive: true, effects: [] };
	const auxiliary = { id: 'stems', name: 'Stems', role: 'auxiliary', channelCount: 2 } as const;
	const output = { kind: 'output', id: auxiliary.id } as const;
	const emptyRoute: MixerEdgeV21 = { id: 'empty-stems-feed', kind: 'assignment',
		source: { kind: 'mixer-node', id: group.id }, destination: output,
		position: 'post-fader', level: 1, enabled: true, channelMap: [0, 1] };
	const silentTrackId = tracks.at(-1)?.id;
	const retained = base.mixer.edges.map(edge => edge.source.kind === 'track' && edge.source.id === silentTrackId
		? { ...edge, channelMap: [-1, -1] } : edge);
	const guideEdge = retained.find(edge => edge.source.kind === 'track' && edge.source.id === tracks[0]?.id);
	assert.ok(guideEdge);
	const project = createSoundscaperProject({ ...base,
		mixer: { ...base.mixer, groups: [group], outputs: [...base.mixer.outputs, auxiliary], edges: [...retained, emptyRoute] },
		automationLanes: [guideEdge, emptyRoute].map(edge => ({
			id: `${edge.id}:level`, timebase: 'absolute-samples',
			address: { kind: 'edge', edgeId: edge.id, parameterId: 'level' },
			points: [{ id: 'opening', position: 0, value: 0.5 }], segments: [],
		})),
	});
	const pcm = [0.25, -0.5].map(level => createFixtureSamples(FRAMES, (frame) => frame === 0 ? -0 : level));
	await fixture.open(project, new Map([[guide.id, pcm]]));
	const opening = clipboardProject(controller.project);
	const before = await fixture.render(FRAMES);
	assert.deepEqual(before.map(channel => channel[FRAMES / 2]), [0.125, -0.25]);
	const get = Map.prototype.get;
	let inspectedTracks = 0;
	const observation = context.mock.method(Map.prototype, 'get', function (this: Map<unknown, unknown>, key: unknown) {
		if (key === 'master') {
			const stack = new Error().stack;
			if (stack?.includes('at addConnection') && stack.includes('at mixerNodesSilencedByChannelMaps')) inspectedTracks++;
		}
		return get.call(this, key);
	});
	try { await controller.actions.mixer.removeBus('group', group.id); }
	finally { observation.mock.restore(); }
	const edited = clipboardProject(controller.project);
	const silentTerminal: MixerEdgeV21 = { ...emptyRoute, id: 'assignment:master:output:stems:silent',
		source: { kind: 'master' }, channelMap: [-1, -1] };
	assert.deepEqual(edited.mixer.groups, []);
	assert.deepEqual(edited.mixer.outputs, opening.mixer.outputs);
	assert.deepEqual(edited.mixer.edges, [...retained, silentTerminal]);
	assert.deepEqual(edited.automationLanes, opening.automationLanes.filter(({ id }) => id === `${guideEdge.id}:level`));
	assertPcmChannelsEqual(await fixture.render(FRAMES), before, 'identical automated Main guide');
	assertPcmChannelsEqual(await readCustodyPcm(store, guide), pcm, 'signed-zero guide source');
	await controller.actions.edit.undo();
	assert.deepEqual(clipboardProject(controller.project).mixer, opening.mixer);
	await controller.actions.edit.redo();
	assert.deepEqual(clipboardProject(controller.project).mixer, edited.mixer);
	assert.equal(inspectedTracks, 0, 'a retired group with no incoming signal needs no former route classification');
});

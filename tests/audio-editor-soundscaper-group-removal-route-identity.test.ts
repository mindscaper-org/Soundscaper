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

const FRAMES = 256;
const RATE = 48_000;

void test('removing a reopened Auxiliary-only group does not replace its authored route with a matching Master ID', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, store } = fixture;
	const voice = createAudioSource({ id: 'voice-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 1 });
	const guide = createAudioSource({ id: 'guide-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 1 });
	const voiceClip = createAudioClip({ id: 'voice-clip', sourceId: voice.id, durationFrames: FRAMES });
	const guideClip = createAudioClip({ id: 'guide-clip', sourceId: guide.id, timelineStartFrame: FRAMES, durationFrames: FRAMES });
	const voiceTrack = createAudioTrack({ id: 'voice', clipIds: [voiceClip.id] });
	const guideTrack = createAudioTrack({ id: 'guide', clipIds: [guideClip.id] });
	const base = createSoundscaperProject({ id: 'group-removal-route-identity', sampleRate: RATE,
		sources: [voice, guide], clips: [voiceClip, guideClip], tracks: [voiceTrack, guideTrack],
	});
	const group: MixerStripV21 = { id: 'dialogue-stems', name: 'Dialogue stems', color: '#808080',
		channelCount: 2, gain: 1, pan: 0, mute: false, solo: false, collapsed: false, effectsActive: true, effects: [],
	};
	const groupRef = { kind: 'mixer-node', id: group.id } as const;
	const auxiliary = { id: 'stems', name: 'Dialogue', role: 'auxiliary', channelCount: 2 } as const;
	const auxiliaryRef = { kind: 'output', id: auxiliary.id } as const;
	const voiceRef = { kind: 'track', id: voiceTrack.id } as const;
	const reusedId = 'assignment:track:voice:master';
	const voiceToGroup: MixerEdgeV21 = { id: reusedId, kind: 'assignment', source: voiceRef,
		destination: groupRef, position: 'post-fader', level: 1, enabled: true, channelMap: [0, 0] };
	const groupToAuxiliary: MixerEdgeV21 = { ...voiceToGroup, id: 'dialogue-to-stems', source: groupRef,
		destination: auxiliaryRef, channelMap: [0, 1] };
	const retained = base.mixer.edges.filter(edge => edge.source.kind !== 'track' || edge.source.id !== voiceTrack.id);
	const project = createSoundscaperProject({ ...base,
		mixer: { ...base.mixer, groups: [group], outputs: [...base.mixer.outputs, auxiliary],
			edges: [...retained, voiceToGroup, groupToAuxiliary],
		},
	});
	const voicePcm = [new Float32Array(FRAMES).fill(0.25)];
	const guidePcm = [createFixtureSamples(FRAMES, (frame) => frame === 0 ? -0 : (frame % 23 - 9) / 64)];
	await fixture.open(project, new Map([[voice.id, voicePcm], [guide.id, guidePcm]]));
	const opening = clipboardProject(controller.project);
	assert.deepEqual(opening.mixer.edges.find(edge => edge.id === reusedId), voiceToGroup);
	const originalMain = await fixture.render(FRAMES * 2);
	assert.equal(originalMain[0]![FRAMES / 2], 0, 'dialogue is isolated from Main');
	assert.ok(Math.abs(originalMain[0]![FRAMES + 1]!) > 0.01, 'guide reaches Main through Master');

	await controller.actions.mixer.removeBus('group', group.id);
	const editedMain = await fixture.render(FRAMES * 2);
	assert.equal(editedMain[0]![FRAMES / 2], 0, 'Group removal must not leak dialogue to Main');
	assertPcmChannelsEqual(editedMain, originalMain, 'exact Main isolation and guide after removal');
	const edited = clipboardProject(controller.project);
	const voiceToAuxiliary: MixerEdgeV21 = { ...voiceToGroup, id: 'assignment:track:voice:output:stems', destination: auxiliaryRef };
	assert.deepEqual(edited.mixer.groups, []);
	assert.deepEqual(edited.mixer.outputs, opening.mixer.outputs);
	assert.deepEqual(edited.mixer.edges, [...retained, voiceToAuxiliary]);
	assertPcmChannelsEqual(await readCustodyPcm(store, voice), voicePcm, 'original dialogue PCM');
	assertPcmChannelsEqual(await readCustodyPcm(store, guide), guidePcm, 'original signed-zero guide PCM');

	await controller.actions.edit.undo();
	assert.deepEqual(clipboardProject(controller.project).mixer, opening.mixer);
	await controller.actions.edit.redo();
	assert.deepEqual(clipboardProject(controller.project).mixer, edited.mixer);
	assertPcmChannelsEqual(await fixture.render(FRAMES * 2), originalMain, 'exact Main replay after redo');
});

for (const enabled of [true, false]) {
	void test(`removing a reopened group retires automation on its ${enabled ? 'active' : 'disabled'} edge even when Master reuses the ID`, async context => {
		const fixture = await audioRenderCustody(context);
		const { controller, store } = fixture;
		const voice = createAudioSource({ id: 'voice-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 2 });
		const guide = createAudioSource({ id: 'guide-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 1 });
		const voiceClip = createAudioClip({ id: 'voice-clip', sourceId: voice.id, durationFrames: FRAMES });
		const guideClip = createAudioClip({ id: 'guide-clip', sourceId: guide.id, timelineStartFrame: FRAMES, durationFrames: FRAMES });
		const voiceTrack = createAudioTrack({ id: 'voice', clipIds: [voiceClip.id] });
		const guideTrack = createAudioTrack({ id: 'guide', clipIds: [guideClip.id] });
		const routedGuides = createFixtureArray(64, (index) => createAudioTrack({
			id: `empty-dialogue-guide-${String(index)}`, clipIds: [],
		}));
		const base = createSoundscaperProject({ id: 'retired-group-edge-automation', sampleRate: RATE,
			sources: [voice, guide], clips: [voiceClip, guideClip], tracks: [voiceTrack, guideTrack, ...routedGuides] });
		const group: MixerStripV21 = { id: 'dialogue', name: 'Dialogue', color: '#808080',
			channelCount: 2, gain: 1, pan: 0, mute: false, solo: false, collapsed: false, effectsActive: true, effects: [] };
		const groupRef = { kind: 'mixer-node', id: group.id } as const;
		const voiceRoute = base.mixer.edges.find(edge => edge.source.kind === 'track' && edge.source.id === voiceTrack.id);
		const guideRoute = base.mixer.edges.find(edge => edge.source.kind === 'track' && edge.source.id === guideTrack.id);
		assert.ok(voiceRoute && guideRoute && voiceRoute.destination.kind === 'master');
		const groupInput = { ...voiceRoute, destination: groupRef, enabled };
		const groupReturn: MixerEdgeV21 = { ...voiceRoute, id: 'dialogue-to-master', source: groupRef, channelMap: [0, 1] };
		const main = base.mixer.outputs.find(output => output.role === 'main');
		assert.ok(main);
		const silentVoice: MixerEdgeV21 = { ...voiceRoute, id: 'silent-voice-to-main', level: 0,
			destination: { kind: 'output', id: main.id } };
		const routedGuideTracks = new Set(routedGuides.map(({ id }) => id));
		const guideGroupEdges = new Set(base.mixer.edges.filter(edge => edge.source.kind === 'track'
			&& routedGuideTracks.has(edge.source.id)).map(({ id }) => id));
		assert.equal(guideGroupEdges.size, 64);
		const project = createSoundscaperProject({ ...base,
			mixer: { ...base.mixer, groups: [group],
				edges: [...base.mixer.edges.map(edge => edge.id === voiceRoute.id ? groupInput
					: guideGroupEdges.has(edge.id) ? { ...edge, destination: groupRef } : edge), groupReturn,
					...(enabled ? [] : [silentVoice])] },
			automationLanes: [voiceRoute, guideRoute].map((route, index) => ({
				id: `edge-lane-${index}`, timebase: 'absolute-samples',
				address: { kind: 'edge', edgeId: route.id, parameterId: 'level' },
				points: [{ id: 'opening', position: 0, value: index === 0 ? 0.25 : 0.5 }], segments: [],
			})),
		});
		const voicePcm = [0.25, -0.5].map(level => createFixtureSamples(FRAMES, (frame) => frame === 0 ? -0 : level));
		const guidePcm = [createFixtureSamples(FRAMES, (frame) => frame === 0 ? -0 : (frame % 23 - 9) / 64)];
		await fixture.open(project, new Map([[voice.id, voicePcm], [guide.id, guidePcm]]));
		const opening = clipboardProject(controller.project);
		const before = await fixture.render(FRAMES * 2);
		assert.deepEqual(before.map(channel => channel[FRAMES / 2]), enabled ? [0.0625, -0.125] : [0, 0]);

		let unautomatedEdgeWrites = 0;
		let automatedEdgeWrites = 0;
		const add = Set.prototype.add;
		const observation = context.mock.method(Set.prototype, 'add', function (this: Set<unknown>, value: unknown) {
			if (typeof value === 'string' && (value === voiceRoute.id || guideGroupEdges.has(value))
				&& new Error().stack?.includes('retireMixerBusAutomation')) {
				if (value === voiceRoute.id) automatedEdgeWrites++;
				else unautomatedEdgeWrites++;
			}
			return add.call(this, value);
		});
		try { await controller.actions.mixer.removeBus('group', group.id); }
		finally { observation.mock.restore(); }
		const edited = clipboardProject(controller.project);
		assert.deepEqual(edited.mixer.edges.find(edge => edge.id === voiceRoute.id), { ...voiceRoute, enabled });
		assert.deepEqual(edited.automationLanes, opening.automationLanes.filter(lane => lane.id === 'edge-lane-1'),
			'the replacement Master path must not inherit the deleted Group path level');
		const after = await fixture.render(FRAMES * 2);
		assert.deepEqual(after.map(channel => channel[FRAMES / 2]), enabled ? [0.25, -0.5] : [0, 0]);
		assertPcmChannelsEqual(after.map(channel => channel.subarray(FRAMES)), before.map(channel => channel.subarray(FRAMES)),
			'independent guide edge automation');
		assertPcmChannelsEqual(await readCustodyPcm(store, voice), voicePcm, 'original signed-zero voice PCM');
		assertPcmChannelsEqual(await readCustodyPcm(store, guide), guidePcm, 'original signed-zero guide PCM');
		await controller.actions.edit.undo();
		assert.deepEqual(clipboardProject(controller.project).automationLanes, opening.automationLanes);
		assertPcmChannelsEqual(await fixture.render(FRAMES * 2), before, 'restored original group and automation');
		await controller.actions.edit.redo();
		assert.deepEqual(clipboardProject(controller.project).automationLanes, edited.automationLanes);
		assertPcmChannelsEqual(await fixture.render(FRAMES * 2), after, 'redone Master route and independent automation');
		assert.ok(automatedEdgeWrites > 0, 'the retirement pass handled the automated Group route');
		assert.equal(unautomatedEdgeWrites, 0, 'unautomated group routes need no automation retirement records');
	});
}

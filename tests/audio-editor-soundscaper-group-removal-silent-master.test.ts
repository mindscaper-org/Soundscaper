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
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const RATE = 48_000;
const FRAMES = 256;
const ALTERNATE = { id: 'alternate', name: 'Alternate mix', role: 'auxiliary', channelCount: 2 } as const;
const MAIN = { kind: 'output', id: 'main' } as const;
const SILENT_AUX: MixerEdgeV21 = { id: 'assignment:master:output:alternate:silent', kind: 'assignment', source: { kind: 'master' },
	destination: { kind: 'output', id: ALTERNATE.id }, position: 'post-fader', level: 1, enabled: true, channelMap: [-1, -1] };

for (const masterAudible of [false, true]) {
	void test(`removing a reopened upstream group restores Main with ${masterAudible ? 'an audible' : 'a silent'} Master`, async context => {
		const fixture = await audioRenderCustody(context);
		const { controller, store } = fixture;
		const speech = createAudioSource({ id: 'speech-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 1 });
		const guide = createAudioSource({ id: 'guide-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 1 });
		const speechClip = createAudioClip({ id: 'speech-clip', sourceId: speech.id, durationFrames: FRAMES });
		const guideClip = createAudioClip({ id: 'guide-clip', sourceId: guide.id, timelineStartFrame: FRAMES, durationFrames: FRAMES });
		const voice = createAudioTrack({ id: 'voice', clipIds: [speechClip.id] });
		const guideTrack = createAudioTrack({ id: 'guide', clipIds: [guideClip.id] });
		const base = createSoundscaperProject({ id: 'group-removal-silent-master', sampleRate: RATE,
			sources: [speech, guide], clips: [speechClip, guideClip], tracks: [voice, guideTrack],
		});
		const groups = ['retired-group', 'continued-group'].map((id): MixerStripV21 => ({ id, name: id, color: '#808080',
			channelCount: 2, gain: 1, pan: 0, mute: false, solo: false, collapsed: false, effectsActive: true, effects: [],
		}));
		const retired = { kind: 'mixer-node', id: groups[0]!.id } as const;
		const continued = { kind: 'mixer-node', id: groups[1]!.id } as const;
		const toBridge: MixerEdgeV21 = { id: 'retired-to-continued', kind: 'assignment', source: retired,
			destination: continued, position: 'post-fader', level: 1, enabled: true, channelMap: [0, 1] };
		const toMain: MixerEdgeV21 = { ...toBridge, id: 'continued-to-main', source: continued, destination: MAIN };
		const edges = base.mixer.edges.flatMap((edge): MixerEdgeV21[] => {
			if (edge.source.kind === 'master') return masterAudible ? [{ ...edge, channelMap: [] }] : [];
			return [edge.source.kind === 'track' && edge.source.id === voice.id
				? { ...edge, id: `assignment:track:${voice.id}:mixer-node:${retired.id}`, destination: retired }
				: { ...edge, destination: MAIN }];
		});
		const project = createSoundscaperProject({ ...base,
			mixer: { ...base.mixer, groups, outputs: [...base.mixer.outputs, ALTERNATE], edges: [...edges, toBridge, toMain, SILENT_AUX] },
		});
		const speechPcm = [new Float32Array(FRAMES).fill(0.25)];
		const guidePcm = [createFixtureSamples(FRAMES, (frame) => frame === 0 ? -0 : (frame % 23 - 9) / 64)];
		await fixture.open(project, new Map([[speech.id, speechPcm], [guide.id, guidePcm]]));
		const opening = clipboardProject(controller.project);
		const beforeRender = await fixture.render(FRAMES * 2);
		assert.ok(beforeRender[0]![FRAMES / 2]! > 0.1, 'dialogue reached Main through both authored groups');
		await controller.actions.mixer.removeBus('group', retired.id);
		const edited = clipboardProject(controller.project);
		assertPcmChannelsEqual(await fixture.render(FRAMES * 2), beforeRender, 'dialogue and independent guide after group removal');
		assert.deepEqual(edited.mixer.groups, [groups[1]]);
		assert.deepEqual(edited.mixer.outputs, opening.mixer.outputs);
		assert.deepEqual(edited.mixer.edges.find(edge => edge.id === SILENT_AUX.id), SILENT_AUX);
		const destination = masterAudible ? { kind: 'master' } as const : MAIN;
		const expected: MixerEdgeV21 = { id: masterAudible ? 'assignment:track:voice:master' : 'assignment:track:voice:output:main',
			kind: 'assignment', source: { kind: 'track', id: voice.id }, destination,
			position: 'post-fader', level: 1, enabled: true, channelMap: [0, 0] };
		assert.deepEqual(edited.mixer.edges.filter(edge => edge.source.kind === 'track' && edge.source.id === voice.id), [expected]);
		const retainedEdges = opening.mixer.edges.filter(edge => (edge.destination.kind !== 'mixer-node' || edge.destination.id !== retired.id)
			&& (edge.source.kind !== 'mixer-node' || edge.source.id !== retired.id));
		assert.deepEqual(edited.mixer.edges.filter(edge => edge.id !== expected.id), retainedEdges);
		assertPcmChannelsEqual(await readCustodyPcm(store, speech), speechPcm, 'original dialogue PCM');
		assertPcmChannelsEqual(await readCustodyPcm(store, guide), guidePcm, 'original signed-zero guide PCM');
		await controller.actions.edit.undo();
		assert.deepEqual(clipboardProject(controller.project).mixer, opening.mixer);
		await controller.actions.edit.redo();
		assert.deepEqual(clipboardProject(controller.project).mixer, edited.mixer);
	});
}

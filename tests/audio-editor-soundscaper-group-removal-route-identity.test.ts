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
	const guidePcm = [Float32Array.from({ length: FRAMES }, (_, frame) => frame === 0 ? -0 : (frame % 23 - 9) / 64)];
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

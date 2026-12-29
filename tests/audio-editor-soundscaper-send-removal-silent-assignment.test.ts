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
const SILENT = [-1, -1] as const;
const MONO_TO_STEREO = [0, 0] as const;
const STEREO = [0, 1] as const;
const MASTER = { kind: 'master' } as const;

for (const { scenario, input, returned, dry, restores, audible } of [
	{ scenario: 'the only audible path', input: MONO_TO_STEREO, returned: STEREO, dry: SILENT, restores: true, audible: true },
	{ scenario: 'a silent input and a healthy partial dry map', input: SILENT, returned: STEREO, dry: [0, -1], restores: false, audible: true },
	{ scenario: 'an explicitly silent input', input: SILENT, returned: STEREO, dry: SILENT, restores: false, audible: false },
	{ scenario: 'an explicitly silent return', input: MONO_TO_STEREO, returned: SILENT, dry: SILENT, restores: false, audible: false },
]) {
	void test(`reopened Remove Send preserves programme when the Send is ${scenario}`, async context => {
		const fixture = await audioRenderCustody(context);
		const { controller, store } = fixture;
		const speech = createAudioSource({ id: 'speech-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 1 });
		const guide = createAudioSource({ id: 'guide-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 1 });
		const speechClip = createAudioClip({ id: 'speech-clip', sourceId: speech.id, durationFrames: FRAMES });
		const guideClip = createAudioClip({ id: 'guide-clip', sourceId: guide.id, timelineStartFrame: FRAMES, durationFrames: FRAMES });
		const voice = createAudioTrack({ id: 'voice', clipIds: [speechClip.id] });
		const guideTrack = createAudioTrack({ id: 'guide', clipIds: [guideClip.id] });
		const base = createSoundscaperProject({ id: 'send-removal-signal-reachability', sampleRate: RATE,
			sources: [speech, guide], clips: [speechClip, guideClip], tracks: [voice, guideTrack] });
		const send: MixerStripV21 = { id: 'retired-send', name: 'Retired send', color: '#808080',
			channelCount: 2, gain: 1, pan: 0, mute: false, solo: false, collapsed: false, effectsActive: true, effects: [] };
		const node = { kind: 'mixer-node', id: send.id } as const;
		const defaultRoute = base.mixer.edges.find(edge => edge.source.kind === 'track' && edge.source.id === voice.id);
		assert.ok(defaultRoute);
		const dryRoute = { ...defaultRoute, channelMap: dry };
		const sendInput: MixerEdgeV21 = { ...defaultRoute, id: 'voice-to-send', kind: 'send', destination: node, channelMap: input };
		const sendReturn: MixerEdgeV21 = { ...defaultRoute, id: 'send-to-master', source: node, destination: MASTER, channelMap: returned };
		const retained = base.mixer.edges.map(edge => edge.id === defaultRoute.id ? dryRoute : edge);
		const project = createSoundscaperProject({ ...base,
			mixer: { ...base.mixer, sends: [send], edges: [...retained, sendInput, sendReturn] } });
		const speechPcm = [new Float32Array(FRAMES).fill(0.25)];
		const guidePcm = [createFixtureSamples(FRAMES, (frame) => frame === 0 ? -0 : (frame % 23 - 9) / 64)];
		await fixture.open(project, new Map([[speech.id, speechPcm], [guide.id, guidePcm]]));
		const opening = clipboardProject(controller.project);
		const before = await fixture.render(FRAMES * 2);
		const speechBefore = before[0]![FRAMES / 2]!;
		if (audible) assert.ok(speechBefore > 0.1, 'speech reaches Main through an authored route');
		else assert.equal(speechBefore, 0, 'authored channel maps silence speech');
		assert.ok(Math.abs(before[0]![FRAMES + 1]!) > 0.01, 'independent guide reaches Main');

		await controller.actions.mixer.removeBus('send', send.id);
		const edited = clipboardProject(controller.project);
		const after = await fixture.render(FRAMES * 2);
		assert.equal(after[0]![FRAMES / 2], speechBefore, 'Send removal preserves the intended speech sample');
		assertPcmChannelsEqual(after, before, 'exact programme and independent guide after removal');
		assert.deepEqual(edited.mixer.sends, []);
		const fallback = { ...defaultRoute, id: `${defaultRoute.id}:1` };
		assert.deepEqual(edited.mixer.edges, restores ? [...retained, fallback] : retained);
		assertPcmChannelsEqual(await readCustodyPcm(store, speech), speechPcm, 'original dialogue PCM');
		assertPcmChannelsEqual(await readCustodyPcm(store, guide), guidePcm, 'original signed-zero guide PCM');
		await controller.actions.edit.undo();
		assert.deepEqual(clipboardProject(controller.project).mixer, opening.mixer);
		await controller.actions.edit.redo();
		assert.deepEqual(clipboardProject(controller.project).mixer, edited.mixer);
	});
}

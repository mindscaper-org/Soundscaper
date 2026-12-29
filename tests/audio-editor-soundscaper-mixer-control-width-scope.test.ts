/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const RATE = 48_000;
const FRAMES = 256;
const GUIDE_START = 512;

void test('a mixer gain gesture on reopened audio shares track widths across the edit', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, store } = fixture;
	const voice = createAudioSource({ id: 'mixer-voice-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 2 });
	const guide = createAudioSource({ id: 'mixer-guide-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 2 });
	const voiceClip = createAudioClip({ id: 'voice-clip', sourceId: voice.id, durationFrames: FRAMES });
	const guideClips = createFixtureArray(64, (index) => createAudioClip({ id: `mixer-guide-clip-${String(index)}`,
		sourceId: guide.id, timelineStartFrame: GUIDE_START + index * FRAMES, durationFrames: FRAMES,
	}));
	const voiceTrack = createAudioTrack({ id: 'voice', clipIds: [voiceClip.id] });
	const guideTracks = guideClips.map((clip, index) => createAudioTrack({ id: `mixer-guide-${String(index)}`, clipIds: [clip.id] }));
	const base = createSoundscaperProject({ id: 'mixer-fader-width-scope', sampleRate: RATE,
		sources: [voice, guide], clips: [voiceClip, ...guideClips], tracks: [voiceTrack, ...guideTracks],
	});
	const project = createSoundscaperProject({ ...base, mixer: { ...base.mixer, edges: base.mixer.edges.map(edge => (
		edge.source.kind === 'track' && edge.source.id === voiceTrack.id ? { ...edge, channelMap: [1, 0] } : edge
	)) } });
	const voicePcm = [new Float32Array(FRAMES).fill(0.25), new Float32Array(FRAMES).fill(0.375)];
	const guideLeft = createFixtureSamples(FRAMES, (frame) => frame === 0 ? -0 : (frame % 23 - 9) / 64);
	const guidePcm = [guideLeft, guideLeft.map(sample => sample * -0.5)];
	await fixture.open(project, new Map([[voice.id, voicePcm], [guide.id, guidePcm]]));
	const opening = clipboardProject(controller.project);
	const originalMix = await fixture.render(GUIDE_START + FRAMES);
	assert.deepEqual(originalMix.map(channel => channel[FRAMES / 2]), [0.375, 0.25]);
	const address = { kind: 'strip', strip: { kind: 'track', id: voiceTrack.id }, parameterId: 'gain' } as const;
	assert.equal(controller.actions.mixer.beginParameterGesture(address), 1);
	controller.actions.mixer.previewParameterGesture(address, 0.5);
	const set = Map.prototype.set;
	const guideTrackIds = new Set(guideTracks.map(({ id }) => id));
	let guideWidths = 0;
	const observe = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, id: unknown, value: unknown) {
		if (typeof id === 'string' && guideTrackIds.has(id) && typeof value === 'number') {
			const stack = new Error().stack ?? '';
			if (stack.includes('at resolveTerminalChannelWidths') && stack.includes('at reconcileGraphAfterInheritedCommand')) guideWidths++;
		}
		return set.call(this, id, value);
	});
	try { await controller.actions.mixer.commitParameterGesture(address, 0.5); }
	finally { observe.mock.restore(); }
	const edited = clipboardProject(controller.project);
	const editedVoice = edited.tracks.find(track => track.id === voiceTrack.id);
	assert.ok(editedVoice?.type === 'audio');
	assert.equal(editedVoice.gain, 0.5);
	assert.equal(edited.revision, opening.revision + 1);
	assert.deepEqual(edited.mixer, opening.mixer);
	assert.deepEqual(edited.clips, opening.clips);
	const editedMix = await fixture.render(GUIDE_START + FRAMES);
	assert.deepEqual(editedMix.map(channel => channel[FRAMES / 2]), [0.1875, 0.125]);
	assertPcmChannelsEqual(editedMix.map(channel => channel.subarray(GUIDE_START)),
		originalMix.map(channel => channel.subarray(GUIDE_START)), 'independent guide rendering');
	assertPcmChannelsEqual(await readCustodyPcm(store, guide), guidePcm, 'original signed-zero guide PCM');
	await controller.actions.edit.undo();
	assert.deepEqual(clipboardProject(controller.project).tracks, opening.tracks);
	assertPcmChannelsEqual(await fixture.render(GUIDE_START + FRAMES), originalMix, 'exact undo rendering');
	await controller.actions.edit.redo();
	assert.deepEqual(clipboardProject(controller.project).tracks, edited.tracks);
	assert.equal(guideWidths, 64, 'the gain gesture needs a single track-width resolution');
});

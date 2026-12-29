/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { inheritsTrackFolderMuteV12, isTrackFolderMediaStateProjectionV12 } from '../src/common/editor/track-folder-media-runtime.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { readWavePcm } from './helpers/read-wave-pcm.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

for (const staleMap of [false, true]) void test(`reopened Play and delivery retain folder authority with ${staleMap ? 'a projected' : 'an unchanged'} mixer`, async context => {
	const { controller, open, playback, store } = await audioRenderCustody(context);
	const sampleRate = 48_000;
	const frames = 128;
	const voice = createAudioSource({ id: 'hidden-voice', sampleRate, frameCount: frames, channelCount: 1 });
	const guide = createAudioSource({ id: 'independent-guide', sampleRate, frameCount: frames, channelCount: 1 });
	const voiceClip = createAudioClip({ id: 'voice-line', sourceId: voice.id, durationFrames: frames });
	const guideClip = createAudioClip({ id: 'guide-line', sourceId: guide.id, timelineStartFrame: frames, durationFrames: frames });
	const voiceTrack = createAudioTrack({ id: 'dialogue', clipIds: [voiceClip.id] });
	const guideTrack = createAudioTrack({ id: 'guide', clipIds: [guideClip.id] });
	const folders = createFixtureArray(32, (index) => ({ id: `folder-${index}`, name: `Folder ${index}`, mute: index === 0 }));
	const folderIds = new Set(folders.map(({ id }) => id));
	const base = createSoundscaperProject({ id: 'foldered-playback-lineage', sampleRate, sources: [voice, guide],
		clips: [voiceClip, guideClip], tracks: [voiceTrack, guideTrack], trackFolders: folders, primarySequenceId: 'programme',
		sequences: [{ id: 'programme', rate: { num: 30, den: 1 }, trackIds: [voiceTrack.id, guideTrack.id], trackNodes: [
			{ kind: 'folder', id: folders[0]!.id, parentFolderId: null },
			{ kind: 'track', id: voiceTrack.id, parentFolderId: folders[0]!.id },
			...folders.slice(1).map(({ id }) => ({ kind: 'folder' as const, id, parentFolderId: null })),
			{ kind: 'track', id: guideTrack.id, parentFolderId: null },
		] }],
	});
	const guideRoute = base.mixer.edges.find(edge => edge.source.kind === 'track' && edge.source.id === guideTrack.id);
	assert.ok(guideRoute);
	const savedMap = staleMap ? [1, 0] : [0, 0];
	const project = createSoundscaperProject({ ...base,
		mixer: { ...base.mixer, edges: base.mixer.edges.map(edge => edge.id === guideRoute.id ? { ...edge, channelMap: savedMap } : edge) },
	});
	const voicePcm = createFixtureSamples(frames, (frame) => frame === 0 ? -0 : 0.375);
	const guidePcm = createFixtureSamples(frames, (frame) => frame === 0 ? -0 : 0.25);
	await open(project, new Map([[voice.id, [voicePcm]], [guide.id, [guidePcm]]]));
	const reopened = clipboardProject(controller.project);
	const descriptor = Object.getOwnPropertyDescriptor;
	let repeatedLineageReads = 0;
	const stackTraceLimit = Error.stackTraceLimit;
	Error.stackTraceLimit = 20;
	const observation = context.mock.method(Object, 'getOwnPropertyDescriptor', (target: object, key: PropertyKey) => {
		if (key === 'name' && 'id' in target && typeof target.id === 'string' && folderIds.has(target.id)) {
			const stack = new Error().stack ?? '';
			if (stack.includes('at inheritTrackFolderMediaStateProjectionV12') && stack.includes('/editor-project-playback.ts:')) ++repeatedLineageReads;
		}
		return descriptor(target, key);
	});
	let outcome: unknown;
	try {
		await controller.actions.transport.playPause();
		assert.equal(controller.engine.getState().state, 'playing');
		await controller.actions.transport.stop();
		for (const { project: delivery } of [playback.projectForAudioRenderedFallbackDelivery(reopened),
			playback.projectForVideoRenderedFallbackDelivery(reopened)]) {
			assert.ok(isTrackFolderMediaStateProjectionV12(delivery));
			assert.ok(inheritsTrackFolderMuteV12(delivery, voiceTrack.id));
			assert.ok(!inheritsTrackFolderMuteV12(delivery, guideTrack.id));
			assert.deepEqual(delivery.mixer.edges.find(({ id }) => id === guideRoute.id)?.channelMap, staleMap ? [-1, 0] : savedMap);
		}
		outcome = await controller.actions.export.start({ format: 'wav', mode: 'mix', sampleRate, sampleFormat: 'float32',
			channelMapping: 'preserve', dither: 'none', includeTail: false });
	} finally { observation.mock.restore(); Error.stackTraceLimit = stackTraceLimit; }
	assert.ok(outcome && typeof outcome === 'object' && 'url' in outcome && typeof outcome.url === 'string');
	const exportUrl = outcome.url;
	const exported = await fetch(exportUrl).then(async response => {
		assert.ok(response.ok);
		return await response.arrayBuffer();
	}).finally(() => URL.revokeObjectURL(exportUrl));
	const { channels } = readWavePcm(new Uint8Array(exported));
	assertPcmChannelsEqual(channels.map(channel => channel.slice(0, frames)), [new Float32Array(frames), new Float32Array(frames)], 'the muted folder render');
	assert.ok(channels[1]![frames + 16]! > 0);
	assert.equal(channels[0]![frames + 16], staleMap ? 0 : channels[1]![frames + 16]);
	assert.deepEqual(clipboardProject(controller.project).mixer.edges.find(({ id }) => id === guideRoute.id)?.channelMap, savedMap);
	assertPcmChannelsEqual(await readCustodyPcm(store, voice), [voicePcm], 'unchanged signed-zero dialogue');
	assertPcmChannelsEqual(await readCustodyPcm(store, guide), [guidePcm], 'unchanged signed-zero guide');
	context.diagnostic(`${String(repeatedLineageReads)} saved folder rows checked during mixer lineage transfer`);
	if (staleMap) assert.ok(repeatedLineageReads >= folders.length * 3);
	else assert.equal(repeatedLineageReads, 0);
});

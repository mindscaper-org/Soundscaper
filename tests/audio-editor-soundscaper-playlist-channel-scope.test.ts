/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createEffect } from '../src/common/editor/effects.js';
import type { MixerEdgeV21 } from '../src/common/editor/mixer-graph-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { readTrackPlaylists } from '../src/common/editor/track-playlist-records.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;
const FRAMES = 96;
const AUDIO = createFixtureSamples(FRAMES, (frame) => frame === 0 ? -0 : (frame % 23 - 11) / 32);
const STEREO = [AUDIO, AUDIO.map(value => value * -0.5)];
const BED_PCM = [...STEREO, AUDIO.map(value => value * 0.25)];

for (const replacementChannels of [1, 2] as const) {
	const format = replacementChannels === 1 ? 'mono' : 'stereo';
	void test(`Scape playlist recall skips unrelated width entries when recalling ${format}`, async context => {
		const fixture = await audioRenderCustody(context);
		const { controller, store } = fixture;
		const source = createAudioSource({ id: 'dialogue-live', sampleRate: SAMPLE_RATE, frameCount: FRAMES, channelCount: 2 });
		const alternate = createAudioSource({ id: 'dialogue-alt', sampleRate: SAMPLE_RATE, frameCount: FRAMES, channelCount: replacementChannels });
		const guide = createAudioSource({ id: 'guide-recording', sampleRate: SAMPLE_RATE, frameCount: FRAMES, channelCount: 2 });
		const keySource = createAudioSource({ id: 'mono-key-recording', sampleRate: SAMPLE_RATE, frameCount: FRAMES, channelCount: 1 });
		const bedSource = createAudioSource({ id: 'three-channel-bed', sampleRate: SAMPLE_RATE, frameCount: FRAMES, channelCount: 3 });
		const active = createAudioClip({ id: 'voice-live', sourceId: source.id, durationFrames: FRAMES });
		const recalled = createAudioClip({ id: 'voice-alt', sourceId: alternate.id, timelineStartFrame: 168, durationFrames: FRAMES });
		const guides = createFixtureArray(64, (index) => {
			const id = `guide-${String(index)}`;
			const clip = createAudioClip({ id: `${id}-clip`, sourceId: guide.id, durationFrames: FRAMES });
			return { clip, track: createAudioTrack({ id, clipIds: [clip.id] }) };
		});
		const detector = createAudioClip({ id: 'external-key', sourceId: keySource.id, durationFrames: FRAMES });
		const destination = createAudioClip({ id: 'other-bed', sourceId: bedSource.id, durationFrames: FRAMES });
		const voice = createAudioTrack({ id: 'voice', clipIds: [active.id], effects: [createEffect('gate', { id: 'voice-gate' })] });
		const bed = createAudioTrack({ id: 'bed', clipIds: [destination.id], effects: [createEffect('gate', { id: 'bed-gate' })] });
		const key = createAudioTrack({ id: 'key', clipIds: [detector.id] });
		const session = createSoundscaperProject({ id: 'playlist-routed-recall', sampleRate: SAMPLE_RATE,
			sources: [source, alternate, guide, keySource, bedSource], clips: [active, detector, destination, ...guides.map(item => item.clip)],
			tracks: [voice, bed, key, ...guides.map(item => item.track)],
		});
		const groupIds = createFixtureArray(16, (index) => `playlist-group-${index}`);
		const base = applySoundscaperProjectCommand(session, { type: 'batch', commands: [
			...groupIds.map(id => ({ type: 'mixer/bus-add' as const, busType: 'group' as const, bus: { id, name: id } })),
			{ type: 'mixer/route-update', trackId: voice.id, changes: { groupId: groupIds[0]! } },
		] });
		const incoming = sidechain('key-to-voice', key.id, voice.id, 'voice-gate', [0, 0]);
		const outgoing = sidechain('voice-to-bed', voice.id, bed.id, 'bed-gate', [0, 1, -1]);
		const peer = base.mixer.edges.find(edge => edge.source.kind === 'track' && edge.source.id === guides[0]!.track.id);
		assert.ok(peer);
		const routed = createSoundscaperProject({ ...base,
			mixer: { ...base.mixer, edges: [...base.mixer.edges.map(edge => edge.id === peer.id ? { ...edge, channelMap: [1, 0] } : edge), incoming, outgoing] },
		});
		const project = { ...routed,
			metadata: { ...routed.metadata, trackPlaylists: [{ trackId: voice.id, activeId: 'live', playlists: [
				{ id: 'live', name: 'Current cut', state: null },
				{ id: 'alternative', name: 'Alternate take', state: { clips: [recalled], takeGroups: [] } },
			] }] },
		};
		const alternatePcm = STEREO.slice(0, replacementChannels);
		await fixture.open(project, new Map([
			[source.id, STEREO], [alternate.id, alternatePcm], [guide.id, STEREO], [keySource.id, [AUDIO]], [bedSource.id, BED_PCM],
		]));
		const opening = clipboardProject(controller.project);
		const guideIds = new Set(guides.map(item => item.track.id));
		const guideMediaIds = new Set([guide.id, ...guides.map(item => item.clip.id)]);
		const mixerGroupIds = new Set(groupIds);
		const set = Map.prototype.set;
		let unrelatedWidths = 0;
		let unrelatedMedia = 0;
		let mixerWidthEntries = 0;
		const measure = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, id: unknown, value: unknown) {
			if (typeof id === 'string' && (guideIds.has(id) || guideMediaIds.has(id))) {
				const stack = new Error().stack;
				if (stack?.includes('at resolveTerminalChannelWidths') && stack.includes('at applyTrackPlaylistCommandDraft')) {
					if (guideIds.has(id)) unrelatedWidths += 1;
					else unrelatedMedia += 1;
				}
			}
			if (typeof id === 'string' && mixerGroupIds.has(id) && new Error().stack?.includes('at restateSoundscaperMixerChannelMap')) {
				mixerWidthEntries += 1;
			}
			return set.call(this, id, value);
		});
		try { await controller.actions.trackPlaylists.activate(voice.id, 'alternative'); }
		finally { measure.mock.restore(); }
		const result = clipboardProject(controller.project);
		assert.deepEqual(result.clips.find(clip => clip.id === recalled.id), recalled);
		assert.ok(!result.clips.some(clip => clip.id === active.id));
		assert.equal(readTrackPlaylists(result)[0]?.activeId, 'alternative');
		const channelMap = (edgeId: string): readonly number[] | undefined => result.mixer.edges.find(edge => edge.id === edgeId)?.channelMap;
		const voiceRoute = opening.mixer.edges.find(edge => edge.kind === 'assignment' && edge.source.kind === 'track' && edge.source.id === voice.id);
		assert.ok(voiceRoute);
		assert.deepEqual(voiceRoute.destination, { kind: 'mixer-node', id: groupIds[0] });
		assert.deepEqual(channelMap(voiceRoute.id), replacementChannels === 1 ? [0, 0] : [0, 1]);
		assert.deepEqual(channelMap(incoming.id), replacementChannels === 1 ? [0] : [0, 0]);
		assert.deepEqual(channelMap(outgoing.id), replacementChannels === 1 ? [0, 0, -1] : [0, 1, -1]);
		const changed = new Set([voiceRoute.id, incoming.id, outgoing.id]);
		assert.deepEqual(result.mixer.edges.filter(edge => !changed.has(edge.id)), opening.mixer.edges.filter(edge => !changed.has(edge.id)));
		assert.deepEqual(channelMap(peer.id), [1, 0]);
		assertPcmChannelsEqual(await readCustodyPcm(store, alternate), alternatePcm, 'recalled speech');
		assertPcmChannelsEqual(await readCustodyPcm(store, guide), STEREO, 'unrelated recorder');
		controller.actions.edit.undo();
		assert.deepEqual(clipboardProject(controller.project).mixer, opening.mixer);
		assert.deepEqual(clipboardProject(controller.project).clips, opening.clips);
		controller.actions.edit.redo();
		assert.deepEqual(clipboardProject(controller.project).mixer, result.mixer);
		assert.deepEqual(clipboardProject(controller.project).clips, result.clips);
		assert.equal(unrelatedWidths, 0);
		context.diagnostic(`${String(unrelatedMedia)} independent clip and source index entries for playlist channel maps`);
		assert.equal(unrelatedMedia, 0);
		assert.equal(mixerWidthEntries, replacementChannels === 1 ? groupIds.length : 0);
	});
}

void test('creating an empty playlist resolves its mixer width without reading unrelated media', async context => {
	const { controller, open, store, render } = await audioRenderCustody(context);
	const source = createAudioSource({ id: 'empty-voice', sampleRate: SAMPLE_RATE, frameCount: FRAMES, channelCount: 1 });
	const original = createAudioClip({ id: 'empty-voice-clip', sourceId: source.id, durationFrames: FRAMES });
	const voice = createAudioTrack({ id: 'voice', clipIds: [original.id] });
	const guides = createFixtureArray(32, (index) => {
		const guide = createAudioSource({ id: `empty-guide-${index}`, sampleRate: SAMPLE_RATE, frameCount: FRAMES, channelCount: 2 });
		const clip = createAudioClip({ id: `${guide.id}-clip`, sourceId: guide.id, durationFrames: FRAMES,
			timelineStartFrame: FRAMES * (index + 2) });
		const track = createAudioTrack({ id: `${guide.id}-track`, clipIds: [clip.id] });
		return { guide, clip, track };
	});
	const project = createSoundscaperProject({ id: 'playlist-empty-width-scope', sampleRate: SAMPLE_RATE,
		sources: [source, ...guides.map(({ guide }) => guide)], clips: [original, ...guides.map(({ clip }) => clip)],
		tracks: [voice, ...guides.map(({ track }) => track)] });
	await open(project, new Map<string, readonly Float32Array[]>([[source.id, [AUDIO]], ...guides.map(({ guide }) => [guide.id, STEREO] as const)]));
	const opening = clipboardProject(controller.project);
	const before = await render(FRAMES * 3);
	const filter = Array.prototype.filter;
	let inspectedGuideRecords = 0;
	Array.prototype.filter = new Proxy(filter, { apply(target, receiver: unknown, args: unknown[]) {
		const result: unknown = Reflect.apply(target, receiver, args);
		if (Array.isArray(receiver) && Array.isArray(result) && result.length === 0
			&& new Error().stack?.includes('at resolveSoundscaperSelectedTrackWidths')) {
			for (const candidate of receiver as readonly unknown[]) {
				if (candidate && typeof candidate === 'object' && 'id' in candidate
					&& typeof candidate.id === 'string' && candidate.id.startsWith('empty-guide-')) inspectedGuideRecords += 1;
			}
		}
		return result;
	} });
	let emptyId: Awaited<ReturnType<typeof controller.actions.trackPlaylists.create>>;
	try { emptyId = await controller.actions.trackPlaylists.create(voice.id, 'Empty take', 'empty', 'Original'); }
	finally { Array.prototype.filter = filter; }
	const edited = clipboardProject(controller.project);
	const playlists = readTrackPlaylists(edited).find(list => list.trackId === voice.id);
	assert.ok(playlists && emptyId);
	assert.equal(playlists.activeId, emptyId);
	assert.deepEqual(playlists.playlists.find(item => item.name === 'Original')?.state?.clips, [original]);
	assert.deepEqual(edited.clips, opening.clips.slice(1));
	const voiceEdge = edited.mixer.edges.find(edge => edge.kind === 'assignment' && edge.source.kind === 'track' && edge.source.id === voice.id);
	assert.deepEqual(voiceEdge?.channelMap, [0, 1]);
	assert.deepEqual(edited.mixer.edges.filter(edge => edge.id !== voiceEdge?.id), opening.mixer.edges.filter(edge => edge.id !== voiceEdge?.id));
	const after = await render(FRAMES * 3);
	assert.ok(after.every(channel => channel.subarray(0, FRAMES * 2).every(sample => sample === 0)));
	assertPcmChannelsEqual(after.map(channel => channel.subarray(FRAMES * 2)),
		before.map(channel => channel.subarray(FRAMES * 2)), 'exact independent guide output');
	assertPcmChannelsEqual(await readCustodyPcm(store, source), [AUDIO], 'original signed-zero voice');
	await controller.actions.edit.undo();
	assert.deepEqual(clipboardProject(controller.project).mixer, opening.mixer);
	assertPcmChannelsEqual(await render(FRAMES * 3), before, 'restored original playback');
	await controller.actions.edit.redo();
	assert.deepEqual(clipboardProject(controller.project).mixer, edited.mixer);
	context.diagnostic(`${inspectedGuideRecords} unrelated media records inspected to resolve an empty playlist width`);
	assert.equal(inspectedGuideRecords, 0);
});

function sidechain(id: string, from: string, to: string, effectId: string, channelMap: readonly number[]): MixerEdgeV21 {
	return { id, kind: 'sidechain', source: { kind: 'track', id: from },
		destination: { kind: 'effect-sidechain', strip: { kind: 'track', id: to }, effectId },
		position: 'pre-fader', level: 1, enabled: true, channelMap };
}

void test('Scape playlist recall leaves an implicit channel map to the playback graph', async context => {
	const { controller, open, render, store } = await audioRenderCustody(context);
	const source = createAudioSource({ id: 'implicit-original', sampleRate: SAMPLE_RATE, frameCount: FRAMES, channelCount: 2 });
	const mono = createAudioSource({ id: 'implicit-mono', sampleRate: SAMPLE_RATE, frameCount: FRAMES, channelCount: 1 });
	const guide = createAudioSource({ id: 'implicit-guide', sampleRate: SAMPLE_RATE, frameCount: FRAMES, channelCount: 2 });
	const original = createAudioClip({ id: 'original-voice', sourceId: source.id, durationFrames: FRAMES });
	const alternate = createAudioClip({ id: 'alternate-voice', sourceId: mono.id, durationFrames: FRAMES });
	const guideClip = createAudioClip({ id: 'guide-clip', sourceId: guide.id, timelineStartFrame: FRAMES, durationFrames: FRAMES });
	const voiceTrack = createAudioTrack({ id: 'voice', clipIds: [original.id] });
	const guideTrack = createAudioTrack({ id: 'guide', clipIds: [guideClip.id] });
	const base = createSoundscaperProject({ id: 'playlist-implicit-route', sampleRate: SAMPLE_RATE,
		sources: [source, mono, guide], clips: [original, guideClip], tracks: [voiceTrack, guideTrack] });
	const routed = createSoundscaperProject({ ...base,
		mixer: { ...base.mixer, edges: base.mixer.edges.map(edge => edge.source.kind !== 'track' ? edge
			: { ...edge, channelMap: edge.source.id === voiceTrack.id ? [] : [1, 0] }) },
	});
	const project = { ...routed,
		metadata: { ...routed.metadata, trackPlaylists: [{ trackId: voiceTrack.id, activeId: 'live', playlists: [
			{ id: 'live', name: 'Live', state: null },
			{ id: 'alternate', name: 'Mono take', state: { clips: [alternate], takeGroups: [] } },
		] }] },
	};
	await open(project, new Map([[source.id, STEREO], [mono.id, [AUDIO]], [guide.id, STEREO]]));
	const opening = clipboardProject(controller.project);
	const before = await render(FRAMES * 2);
	let ownWidthEntries = 0;
	const set = Map.prototype.set;
	const probe = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, id: unknown, value: unknown) {
		if (id === voiceTrack.id && new Error().stack?.includes('resolveSoundscaperSelectedTrackWidths')) ownWidthEntries++;
		return set.call(this, id, value);
	});
	try { await controller.actions.trackPlaylists.activate(voiceTrack.id, 'alternate'); }
	finally { probe.mock.restore(); }
	const recalled = clipboardProject(controller.project);
	assert.deepEqual(recalled.mixer, opening.mixer);
	assert.deepEqual(recalled.clips.find(({ id }) => id === alternate.id), alternate);
	const after = await render(FRAMES * 2);
	const centre = Math.fround(AUDIO[15]! * Math.SQRT1_2);
	assert.deepEqual(after.map(channel => channel[15]), [centre, centre]);
	assertPcmChannelsEqual(after.map(channel => channel.subarray(FRAMES)), before.map(channel => channel.subarray(FRAMES)), 'exact independent routed guide');
	assertPcmChannelsEqual(await readCustodyPcm(store, mono), [AUDIO], 'original signed-zero mono take');
	await controller.actions.edit.undo();
	assertPcmChannelsEqual(await render(FRAMES * 2), before, 'restored original stereo take');
	await controller.actions.edit.redo();
	assertPcmChannelsEqual(await render(FRAMES * 2), after, 'restored implicit mono route');
	assert.equal(ownWidthEntries, 0, 'there is no authored channel map to restate');
});

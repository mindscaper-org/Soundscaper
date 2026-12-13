/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createEffect } from '../src/common/editor/effects.js';
import type { MixerEdgeV21 } from '../src/common/editor/mixer-graph-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { readTrackPlaylists } from '../src/common/editor/track-playlist-records.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';

const SAMPLE_RATE = 48_000;
const FRAMES = 96;
const AUDIO = Float32Array.from({ length: FRAMES }, (_, frame) => frame === 0 ? -0 : (frame % 23 - 11) / 32);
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
		const guides = Array.from({ length: 64 }, (_, index) => {
			const id = `guide-${String(index)}`;
			const clip = createAudioClip({ id: `${id}-clip`, sourceId: guide.id, durationFrames: FRAMES });
			return { clip, track: createAudioTrack({ id, clipIds: [clip.id] }) };
		});
		const detector = createAudioClip({ id: 'external-key', sourceId: keySource.id, durationFrames: FRAMES });
		const destination = createAudioClip({ id: 'other-bed', sourceId: bedSource.id, durationFrames: FRAMES });
		const voice = createAudioTrack({ id: 'voice', clipIds: [active.id], effects: [createEffect('gate', { id: 'voice-gate' })] });
		const bed = createAudioTrack({ id: 'bed', clipIds: [destination.id], effects: [createEffect('gate', { id: 'bed-gate' })] });
		const key = createAudioTrack({ id: 'key', clipIds: [detector.id] });
		const base = createSoundscaperProject({ id: 'playlist-routed-recall', sampleRate: SAMPLE_RATE,
			sources: [source, alternate, guide, keySource, bedSource], clips: [active, detector, destination, ...guides.map(item => item.clip)],
			tracks: [voice, bed, key, ...guides.map(item => item.track)],
		});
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
		const set = Map.prototype.set;
		let unrelatedWidths = 0;
		let unrelatedMedia = 0;
		const measure = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, id: unknown, value: unknown) {
			if (typeof id === 'string' && (guideIds.has(id) || guideMediaIds.has(id))) {
				const stack = new Error().stack;
				if (stack?.includes('at resolveTerminalChannelWidths') && stack.includes('at applyTrackPlaylistCommandDraft')) {
					if (guideIds.has(id)) unrelatedWidths += 1;
					else unrelatedMedia += 1;
				}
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
	});
}

function sidechain(id: string, from: string, to: string, effectId: string, channelMap: readonly number[]): MixerEdgeV21 {
	return { id, kind: 'sidechain', source: { kind: 'track', id: from },
		destination: { kind: 'effect-sidechain', strip: { kind: 'track', id: to }, effectId },
		position: 'pre-fader', level: 1, enabled: true, channelMap };
}

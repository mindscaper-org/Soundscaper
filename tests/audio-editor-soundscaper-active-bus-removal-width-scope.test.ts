/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { MixerEdgeV21 } from '../src/common/editor/mixer-graph-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const RATE = 48_000;
const FRAMES = 256;
const GROUP = 'dialogue-group';

void test('removing an active mixer group after Scape reopen only derives widths for its direct feeders', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, store } = fixture;
	const stereo = createAudioSource({ id: 'dialogue-stereo', sampleRate: RATE, frameCount: FRAMES, channelCount: 2 });
	const mono = createAudioSource({ id: 'dialogue-mono', sampleRate: RATE, frameCount: FRAMES, channelCount: 1 });
	const guide = createAudioSource({ id: 'guide-recording', sampleRate: RATE, frameCount: FRAMES, channelCount: 1 });
	const voices = [stereo, mono].map((source, index) => {
		const clip = createAudioClip({ id: `${source.id}-clip`, sourceId: source.id, timelineStartFrame: index * FRAMES, durationFrames: FRAMES });
		return { clip, track: createAudioTrack({ id: `${source.id}-track`, clipIds: [clip.id] }) };
	});
	const guides = createFixtureArray(64, (index) => {
		const clip = createAudioClip({ id: `guide-clip-${String(index)}`, sourceId: guide.id,
			timelineStartFrame: (2 + index) * FRAMES, durationFrames: FRAMES });
		return { clip, track: createAudioTrack({ id: `guide-track-${String(index)}`, clipIds: [clip.id] }) };
	});
	const base = createSoundscaperProject({ id: 'active-group-removal-scope', sampleRate: RATE,
		sources: [stereo, mono, guide], clips: [...voices, ...guides].map(({ clip }) => clip),
		tracks: [...voices, ...guides].map(({ track }) => track),
	});
	const routed = applySoundscaperProjectCommand(base, { type: 'batch', commands: [
		{ type: 'mixer/bus-add', busType: 'group', bus: { id: GROUP, name: 'Dialogue group' } },
		...voices.map(({ track }) => ({ type: 'mixer/route-update' as const, trackId: track.id, changes: { groupId: GROUP } })),
	] });
	const disabledTrackId = guides[0]!.track.id;
	const disabled: MixerEdgeV21 = { id: 'guide-disabled-group', kind: 'assignment', source: { kind: 'track', id: disabledTrackId },
		destination: { kind: 'mixer-node', id: GROUP }, position: 'post-fader', level: 1, enabled: false, channelMap: [0, 0] };
	const project = createSoundscaperProject({ ...routed, mixer: { ...routed.mixer, edges: [...routed.mixer.edges.map(edge => (
		edge.source.kind === 'track' && edge.source.id === disabledTrackId
			? { ...edge, id: 'guide-direct-main', destination: { kind: 'output' as const, id: 'main' } } : edge
	)), disabled] } });
	const stereoPcm = [new Float32Array(FRAMES).fill(0.125), new Float32Array(FRAMES).fill(0.375)];
	const monoPcm = [new Float32Array(FRAMES).fill(-0.25)];
	const guidePcm = [createFixtureSamples(FRAMES, (frame) => frame === 0 ? -0 : (frame % 23 - 9) / 64)];
	await fixture.open(project, new Map([[stereo.id, stereoPcm], [mono.id, monoPcm], [guide.id, guidePcm]]));
	const opening = clipboardProject(controller.project);
	const expectedPcm = await fixture.render(FRAMES * 3);
	const unrelatedTrackIds = new Set(guides.slice(1).map(({ track }) => track.id));
	const unrelatedClipIds = new Set(guides.slice(1).map(({ clip }) => clip.id));
	let unrelatedTracks = 0;
	let unrelatedClips = 0;
	const set = Map.prototype.set;
	const observation = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, id: unknown, value: unknown) {
		if (typeof id === 'string' && (unrelatedTrackIds.has(id) || unrelatedClipIds.has(id))) {
			const stack = new Error().stack?.split('\n') ?? [];
			const frame = stack.findIndex(line => line.includes('at resolveTerminalChannelWidths'));
			const caller = frame >= 0 ? stack[frame + 1] : undefined;
			if (caller?.includes('at removeBus') || caller?.includes('at applySoundscaperMixerSurfaceCommand')) {
				if (unrelatedTrackIds.has(id)) unrelatedTracks++;
				else unrelatedClips++;
			}
		}
		return set.call(this, id, value);
	});
	try { await controller.actions.mixer.removeBus('group', GROUP); }
	finally { observation.mock.restore(); }
	const edited = clipboardProject(controller.project);
	assert.deepEqual(edited.mixer.groups, []);
	assert.deepEqual(edited.tracks, opening.tracks);
	assert.deepEqual(edited.clips, opening.clips);
	const remaining = opening.mixer.edges.filter(edge => (edge.source.kind !== 'mixer-node' || edge.source.id !== GROUP)
		&& (edge.destination.kind !== 'mixer-node' || edge.destination.id !== GROUP));
	const remainingIds = new Set(remaining.map(({ id }) => id));
	assert.deepEqual(edited.mixer.edges.filter(edge => remainingIds.has(edge.id)), remaining);
	for (const [index, { track }] of voices.entries()) {
		assert.deepEqual(edited.mixer.edges.find(edge => edge.id === `assignment:track:${track.id}:master`), {
			id: `assignment:track:${track.id}:master`, kind: 'assignment', source: { kind: 'track', id: track.id },
			destination: { kind: 'master' }, position: 'post-fader', level: 1, enabled: true, channelMap: index === 0 ? [0, 1] : [0, 0],
		});
	}
	assert.deepEqual(edited.mixer.edges.find(edge => edge.id === `assignment:track:${disabledTrackId}:master`), {
		...disabled, id: `assignment:track:${disabledTrackId}:master`, destination: { kind: 'master' },
	});
	assertPcmChannelsEqual(await fixture.render(FRAMES * 3), expectedPcm, 'group removal preserves the unity dialogue and guides');
	assertPcmChannelsEqual(await readCustodyPcm(store, guide), guidePcm, 'original signed-zero guide recording');
	await controller.actions.edit.undo();
	assert.deepEqual(clipboardProject(controller.project).mixer, opening.mixer);
	await controller.actions.edit.redo();
	assert.deepEqual(clipboardProject(controller.project).mixer, edited.mixer);
	assert.deepEqual([unrelatedTracks, unrelatedClips], [0, 0]);
});

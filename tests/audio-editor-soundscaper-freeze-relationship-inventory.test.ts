/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeAudioTrackFreezeV1 } from '../src/common/editor/audio-track-freeze-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperAudioFreezeActions } from '../src/soundscaper/editor-audio-track-freeze-actions.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';
import { arrayOrEmpty } from '../src/common/foundation/array-admission.ts';

const RATE = 48_000;
const FRAMES = 256;

void test('renaming a clip in a reopened unfrozen project skips Freeze media inventories', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, store, playback, native } = fixture;
	const sources = createFixtureArray(64, (index) => createAudioSource({
		id: `source-${index}`, sampleRate: RATE, frameCount: FRAMES, channelCount: 1,
	}));
	const clips = sources.map(({ id }, index) => createAudioClip({ id: `scene-${index}`, sourceId: id,
		title: `Scene ${index}`, timelineStartFrame: index * FRAMES, durationFrames: FRAMES }));
	const binClips = sources.map(({ id }, index) => createAudioClip({ id: `bin-${index}`, sourceId: id,
		title: `Bin ${index}`, durationFrames: FRAMES }));
	const tracks = clips.map(({ id }, index) => createAudioTrack({ id: `track-${index}`, clipIds: [id] }));
	const project = createSoundscaperProject({ id: 'plain-edit-freeze-relationships',
		sampleRate: RATE, sources, clips, tracks, projectBin: { clips: binClips },
		automationLanes: [{
			id: 'guide-gain', address: { kind: 'strip', strip: { kind: 'track', id: tracks[1]!.id }, parameterId: 'gain' },
			timebase: 'absolute-samples', points: [{ id: 'start', position: 0, value: 0.5 }], segments: [],
		}],
	});
	const samples = [createFixtureSamples(FRAMES, (frame) => frame === 0 ? -0 : (frame % 23 - 9) / 64)];
	await fixture.open(project, new Map(sources.map(source => [source.id, samples])));
	const opening = clipboardProject(controller.project);
	const mix = await fixture.render(FRAMES * 2);
	const catalogueNames = new Map([
		[sources[0]!.id, 'sources'],
		[clips[0]!.id, 'timelineClips'],
		[binClips[0]!.id, 'binClips'],
	] as const);
	const copied = { sources: 0, timelineClips: 0, binClips: 0 };
	const map = Array.prototype.map;
	Array.prototype.map = new Proxy(map, {
		apply(target, receiver: unknown, args) {
			const rows: readonly unknown[] = arrayOrEmpty(receiver);
			const first = rows[0];
			if (first && typeof first === 'object' && 'id' in first && typeof first.id === 'string') {
				const name = catalogueNames.get(first.id);
				if (name && new Error().stack?.includes('at validateAudioFreezeRelationships')) copied[name] += rows.length;
			}
			return Reflect.apply(target, receiver, args) as unknown;
		},
	});
	try { await controller.actions.clip.update(clips[0]!.id, { title: 'Reviewed scene' }); }
	finally { Array.prototype.map = map; }
	const edited = clipboardProject(controller.project);
	assert.deepEqual(edited.clips, opening.clips.map(clip => clip.id === clips[0]!.id ? { ...clip, title: 'Reviewed scene' } : clip));
	assert.deepEqual(edited.projectBin, opening.projectBin);
	assert.deepEqual(edited.sources, opening.sources);
	assert.deepEqual(edited.mixer, opening.mixer);
	assert.deepEqual(edited.automationLanes, opening.automationLanes);
	assertPcmChannelsEqual(await fixture.render(FRAMES * 2), mix, 'exact programme through the normal clip rename');
	assertPcmChannelsEqual(await readCustodyPcm(store, sources[0]!), samples, 'original signed-zero source PCM');

	const track = tracks[0]!;
	const freeze = createSoundscaperAudioFreezeActions({ store, playback }, controller, { createRenderEngine: native.createEngine });
	try { await freeze.actions.freeze(track.id); }
	finally { await freeze.dispose(); }
	const frozen = clipboardProject(controller.project);
	const owned = frozen.tracks.find(({ id }) => id === track.id);
	assert.ok(owned?.type === 'audio');
	const rendered = normalizeAudioTrackFreezeV1(owned.audioFreeze);
	let trackInventoryRows = 0;
	Array.prototype.map = new Proxy(map, {
		apply(target, receiver: unknown, args) {
			const first = Array.isArray(receiver) ? receiver[0] as { id?: string } | undefined : undefined;
			if (Array.isArray(receiver) && first?.id === track.id) {
				const stack = new Error().stack;
				if (stack?.split('\n').some(line => line.includes('at recordArray')
					&& line.includes('editor-project-production-validation.ts'))) {
					trackInventoryRows += receiver.length;
				}
			}
			return Reflect.apply(target, receiver, args) as unknown;
		},
	});
	try { assert.ok(validateSoundscaperProject(frozen)); }
	finally { Array.prototype.map = map; }
	assertPcmChannelsEqual(await fixture.render(FRAMES * 2), mix, 'exact programme with admitted frozen media');
	const unauthorized = createAudioClip({ id: 'forged-bin-item', binItemId: 'forged-bin-item',
		sourceId: rendered.derivedSourceId, durationFrames: rendered.renderFrameCount });
	assert.throws(() => validateSoundscaperProject({ ...frozen, projectBin: { ...frozen.projectBin,
		clips: [...frozen.projectBin.clips, unauthorized] } }), /freeze derived source cannot replace retained editable clips/u);
	assert.equal(trackInventoryRows, tracks.length, 'Freeze and automation checks reuse the admitted track records');
	assert.deepEqual(copied, { sources: 0, timelineClips: 0, binClips: 0 });
});

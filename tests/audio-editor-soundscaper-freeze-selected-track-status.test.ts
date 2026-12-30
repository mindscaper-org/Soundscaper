/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeAudioTrackFreezeV1 } from '../src/common/editor/audio-track-freeze-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack, createLabelTrack } from '../src/common/editor/project-media-factory.ts';
import { resolveSoundscaperFreezeStatus } from '../src/common/editor/ui/workspace/useSoundscaperWorkflowWorkspace.ts';
import { createSoundscaperAudioFreezeActions } from '../src/soundscaper/editor-audio-track-freeze-actions.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';
import { arrayOrEmpty } from '../src/common/foundation/array-admission.ts';

const RATE = 48_000;
const FRAMES = 256;

void test('selecting reopened tracks reports Freeze status without copying the complete track catalogue', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, store, playback, native } = fixture;
	const voice = createAudioSource({ id: 'voice-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 1 });
	const guide = createAudioSource({ id: 'guide-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 1 });
	const unused = createFixtureArray(32, (index) => createAudioSource({
		id: `unused-freeze-source-${index}`, sampleRate: RATE, frameCount: FRAMES, channelCount: 1,
	}));
	const speech = createAudioClip({ id: 'dialogue', sourceId: voice.id, durationFrames: FRAMES });
	const reference = createAudioClip({ id: 'reference', sourceId: guide.id, timelineStartFrame: FRAMES, durationFrames: FRAMES });
	const catalogueClips = unused.map((source, index) => createAudioClip({ id: `catalogue-clip-${index}`,
		sourceId: source.id, timelineStartFrame: FRAMES * (index + 2), durationFrames: FRAMES,
	}));
	const programme = createAudioTrack({ id: 'programme', clipIds: [speech.id] });
	const other = createAudioTrack({ id: 'other', clipIds: [reference.id, ...catalogueClips.map(clip => clip.id)] });
	const labels = createLabelTrack({ id: 'labels' });
	const tracks = [programme, other, ...createFixtureArray(125, (index) => createAudioTrack({ id: `peer-${index}` })), labels];
	const project = createSoundscaperProject({ id: 'selected-freeze-status', sampleRate: RATE, sources: [voice, guide, ...unused],
		clips: [speech, reference, ...catalogueClips], tracks });
	const voicePcm = [new Float32Array(FRAMES).fill(0.25)];
	const guidePcm = [createFixtureSamples(FRAMES, (frame) => frame === 0 ? -0 : (frame % 23 - 9) / 64)];
	await fixture.open(project, new Map([[voice.id, voicePcm], [guide.id, guidePcm], ...unused.map(source => [source.id, guidePcm] as const)]));
	const mix = await fixture.render(FRAMES * 2);
	const freeze = createSoundscaperAudioFreezeActions({ store, playback }, controller, { createRenderEngine: native.createEngine });
	context.after(async () => { await freeze.dispose(); });
	await freeze.actions.freeze(programme.id);
	const frozen = clipboardProject(controller.project);
	const owner = frozen.tracks.find(({ id }) => id === programme.id);
	assert.ok(owner?.type === 'audio');
	const capture = normalizeAudioTrackFreezeV1(owner.audioFreeze);
	const derived = frozen.sources.find(({ id }) => id === capture.derivedSourceId);
	assert.ok(derived?.kind === 'audio');
	assert.deepEqual(playback.projectForPlayback(frozen).requiredAudioSourceIds, [derived.id]);
	assertPcmChannelsEqual(await readCustodyPcm(store, derived), voicePcm, 'verified frozen speech PCM');
	const ui = { actions: { audioFreeze: freeze.actions } };
	const map = Array.prototype.map;
	let copiedTracks = 0;
	const unrelatedSourceIds = new Set([guide.id, ...unused.map(source => source.id)]);
	const set = Map.prototype.set;
	let unrelatedSourceEntries = 0;
	const observeSources = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, id: unknown, value: unknown) {
		if (typeof id === 'string' && unrelatedSourceIds.has(id)) {
			const stack = new Error().stack ?? '';
			if (stack.includes('at createCurrentFreezeCheck') || stack.includes('at indexFreezeAdmissionSources')) unrelatedSourceEntries++;
		}
		return set.call(this, id, value);
	});
	Array.prototype.map = new Proxy(map, { apply(target, receiver: unknown, args) {
		const rows: readonly unknown[] = arrayOrEmpty(receiver);
		const first = rows[0];
		if (rows.length === tracks.length && first && typeof first === 'object' && 'id' in first && first.id === programme.id
			&& new Error().stack?.includes('getFreezeStatus')) copiedTracks += rows.length;
		return Reflect.apply(target, receiver, args) as unknown;
	} });
	try {
		for (let selection = 0; selection < 12; ++selection) {
			const track = selection % 2 === 0 ? programme : other;
			await controller.actions.timeline.selectTrack(track.id);
			const active = controller.getSnapshot().selectedTrackId;
			assert.equal(active, track.id);
			assert.equal(resolveSoundscaperFreezeStatus(ui, controller.project, active), track.id === programme.id ? 'fresh' : 'none');
		}
	} finally { Array.prototype.map = map; observeSources.mock.restore(); }
	assert.equal(playback.getFreezeStatus(frozen, labels.id), 'unknown');
	assert.equal(playback.getFreezeStatus(frozen, 'missing-track'), 'unknown');
	assert.equal(playback.getFreezeStatus({ ...frozen, tracks: [...frozen.tracks, owner] }, owner.id), 'unknown');
	assert.equal(playback.getFreezeStatus({ ...frozen, tracks: [...frozen.tracks, null] }, owner.id), 'unknown');
	assert.equal(playback.getFreezeStatus({ ...frozen, sources: [...frozen.sources, voice] }, owner.id), 'stale');
	assertPcmChannelsEqual(await fixture.render(FRAMES * 2), mix, 'exact programme through selection changes');
	assertPcmChannelsEqual(await readCustodyPcm(store, guide), guidePcm, 'independent signed-zero guide PCM');
	assert.equal(copiedTracks, 0);
	assert.equal(unrelatedSourceEntries, 0);
});

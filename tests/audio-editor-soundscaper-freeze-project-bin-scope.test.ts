/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeAudioTrackFreezeV1 } from '../src/common/editor/audio-track-freeze-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperAudioFreezeActions } from '../src/soundscaper/editor-audio-track-freeze-actions.ts';
import { renderFreezeBody } from '../src/soundscaper/editor-audio-track-freeze-render.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;
const START_FRAME = 128;
const FRAME_COUNT = 64;

void test('reopened Track Freeze projects only the selected track’s clips', async context => {
	const f = await audioRenderCustody(context);
	const { controller, store, playback, native } = f;
	const source = createAudioSource({ id: 'voice-source', sampleRate: SAMPLE_RATE, frameCount: FRAME_COUNT, channelCount: 1 });
	const guideSource = createAudioSource({ id: 'guide-and-bin-source', sampleRate: SAMPLE_RATE, frameCount: FRAME_COUNT, channelCount: 1 });
	const voice = createAudioClip({ id: 'dialogue', sourceId: source.id, timelineStartFrame: START_FRAME, durationFrames: FRAME_COUNT });
	const track = createAudioTrack({ id: 'voice', clipIds: [voice.id] });
	const guides = createFixtureArray(96, (index) => createAudioClip({
		id: `guide-clip-${String(index)}`, sourceId: guideSource.id, timelineStartFrame: index * 64, durationFrames: 32,
	}));
	const guideTrack = createAudioTrack({ id: 'guide-track', clipIds: guides.map(({ id }) => id) });
	const binClips = createFixtureArray(64, (index) => createAudioClip({
		id: `unused-bin-clip-${String(index)}`, sourceId: guideSource.id, sourceStartFrame: index % 16, durationFrames: 40,
	}));
	const project = createSoundscaperProject({ id: 'freeze-project-bin-scope', sampleRate: SAMPLE_RATE,
		sources: [source, guideSource], clips: [...guides, voice], tracks: [track, guideTrack], projectBin: { clips: binClips },
	});
	const voicePcm = createFixtureSamples(FRAME_COUNT, (index) => (index % 9 - 4) / 16);
	const guidePcm = createFixtureSamples(FRAME_COUNT, (index) => index === 0 ? -0 : (index % 11 - 5) / 32);
	await f.open(project, new Map([[source.id, [voicePcm]], [guideSource.id, [guidePcm]]]));
	const opening = clipboardProject(controller.project);
	const reference = await renderFreezeBody(store, controller, native.createEngine, {
		project: { ...opening, projectBin: { clips: [] } }, trackId: track.id, sampleRate: SAMPLE_RATE,
		renderStartFrame: START_FRAME, renderFrameCount: FRAME_COUNT,
	});
	assert.ok(reference.body.channels[0]!.some(sample => Math.abs(sample) > 0.1));

	const freeze = createSoundscaperAudioFreezeActions({ store, playback }, controller, { createRenderEngine: native.createEngine,
		prepareTimePitchCaches: (snapshot, signal) => controller.prepareCommittedTimePitchCaches(snapshot, signal),
	});
	const originalMap = Array.prototype.map;
	let freezeBinProjections = 0;
	let freezeGuideProjections = 0;
	let freezeVoiceProjections = 0;
	Array.prototype.map = new Proxy(originalMap, {
		apply(target, receiver: unknown, args) {
			if (Array.isArray(receiver)) {
				const first: unknown = receiver[0];
				if (first && typeof first === 'object' && 'id' in first
					&& (first.id === binClips[0]?.id || first.id === guides[0]?.id || first.id === voice.id)) {
					const stack = new Error().stack ?? '';
					if (stack.includes('at resolveRuntimeProjectProjection') && stack.includes('at freezeTimelineProjection')) {
						if (first.id === binClips[0]?.id) freezeBinProjections += receiver.length;
						else {
							freezeVoiceProjections += 1;
							freezeGuideProjections += receiver.length - 1;
						}
					}
				}
			}
			return Reflect.apply(target, receiver, args) as unknown;
		},
	});
	try { await freeze.actions.freeze(track.id); }
	finally { Array.prototype.map = originalMap; await freeze.dispose(); }

	const frozen = clipboardProject(controller.project);
	assert.deepEqual(frozen.projectBin, opening.projectBin);
	assert.deepEqual(frozen.clips, opening.clips);
	const owner = frozen.tracks.find(({ id }) => id === track.id);
	assert.ok(owner?.type === 'audio');
	const relationship = normalizeAudioTrackFreezeV1(owner.audioFreeze);
	assert.deepEqual([relationship.renderStartFrame, relationship.renderFrameCount], [START_FRAME, FRAME_COUNT]);
	const rendered = frozen.sources.find(({ id }) => id === relationship.derivedSourceId);
	assert.ok(rendered?.kind === 'audio');
	assertPcmChannelsEqual(await readCustodyPcm(store, rendered), reference.body.channels, 'exact selected-track render');
	assertPcmChannelsEqual(await readCustodyPcm(store, source), [voicePcm], 'unchanged voice source');
	assertPcmChannelsEqual(await readCustodyPcm(store, guideSource), [guidePcm], 'unchanged guide and Bin signed-zero source');
	context.diagnostic(`Clip coordinate projections in Freeze planning and rendering: ${String(freezeVoiceProjections)} selected, ${String(freezeGuideProjections)} guide, ${String(freezeBinProjections)} Project Bin`);
	assert.equal(freezeVoiceProjections, 2, 'selected clip coordinates are resolved during planning and rendering');
	assert.equal(freezeBinProjections, 0, 'unrelated Project Bin clip coordinate projections in Freeze planning and rendering');
	assert.equal(freezeGuideProjections, 0, 'unrelated timeline clip coordinate projections in Freeze planning and rendering');
});

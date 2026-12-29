/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { computeAudioTrackFreezeDigestsV1, type AudioTrackFreezeV1 } from '../src/common/editor/audio-track-freeze-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { soundscaperAudioTrackFreezeRequirementId } from '../src/soundscaper/editor-project-feature-requirements.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody, independentlyHashPcm } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const RATE = 48_000;
const FRAMES = 256;

void test('renaming a reopened Freeze session reuses the exact track requirement identities', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, playback, store } = fixture;
	const pcm = [createFixtureSamples(FRAMES, (index) => index === 0 ? -0 : (index % 23 - 9) / 64)];
	const contentSha256 = independentlyHashPcm(pcm);
	const source = createAudioSource({ id: 'authored-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 1, contentSha256 });
	const records = createFixtureArray(16, (index) => {
		const derived = createAudioSource({ id: `sealed-${String(index)}`, sampleRate: RATE, frameCount: FRAMES, channelCount: 1, contentSha256 });
		const clip = createAudioClip({ id: `line-${String(index)}`, sourceId: source.id, timelineStartFrame: index * FRAMES, durationFrames: FRAMES });
		const track = createAudioTrack({ id: `ligne-🎙-${String(index)}`, clipIds: [clip.id] });
		const range = { renderStartFrame: index * FRAMES, renderFrameCount: FRAMES };
		const digests = computeAudioTrackFreezeDigestsV1({ ...range, sampleRate: RATE, track, clips: [clip],
			sourceContentIdentities: [{ sourceId: source.id, contentSha256 }], automationLanes: [], tempoMap: null });
		const freeze: AudioTrackFreezeV1 = { ...digests, ...range, schemaVersion: 1, derivedSourceId: derived.id, capturePosition: 'post-insert-pre-strip' };
		return { track: createAudioTrack({ ...track, audioFreeze: freeze }), clip, derived };
	});
	const project = createSoundscaperProject({ id: 'freeze-id-renames', title: 'Rough mix', sampleRate: RATE,
		sources: [source, ...records.map(({ derived }) => derived)], clips: records.map(({ clip }) => clip),
		tracks: records.map(({ track }) => track) });
	await fixture.open(project, new Map(project.sources.map(source => [source.id, pcm])));
	const opening = clipboardProject(controller.project);
	const mix = await fixture.render(FRAMES * records.length);
	const expectedIds = records.map(({ track }) => expectedIdentity(track.id));
	assert.deepEqual(opening.featureRequirements.requirements.map(({ id }) => id), expectedIds);
	const selectedIds = new Set(records.map(({ track }) => track.id));
	const encode = TextEncoder.prototype.encode;
	let redundantEncodes = 0;
	const probe = context.mock.method(TextEncoder.prototype, 'encode', function (this: TextEncoder, input?: string) {
		if (input && selectedIds.has(input) && new Error().stack?.includes('at soundscaperAudioTrackFreezeRequirementId')) redundantEncodes++;
		return encode.call(this, input);
	});
	try {
		for (const title of ['First pass', 'Dialogue edit', 'Final delivery']) await controller.actions.project.rename(title);
	} finally { probe.mock.restore(); }
	const edited = clipboardProject(controller.project);
	assert.equal(edited.title, 'Final delivery');
	assert.equal(edited.revision, opening.revision + 3);
	assert.deepEqual(edited.featureRequirements, opening.featureRequirements);
	assert.deepEqual(edited.tracks, opening.tracks);
	await playback.prepareProjectForActivation?.(edited);
	for (const { track, derived } of records) {
		assert.equal(playback.getFreezeStatus(edited, track.id), 'fresh');
		assertPcmChannelsEqual(await readCustodyPcm(store, derived), pcm, 'exact signed-zero frozen PCM');
	}
	assertPcmChannelsEqual(await fixture.render(FRAMES * records.length), mix, 'unchanged programme after Rename');
	const damaged = { ...edited, featureRequirements: { ...edited.featureRequirements,
		requirements: edited.featureRequirements.requirements.map((requirement, index) => index === 0
			? { ...requirement, displayName: 'Unauthenticated Freeze' } : requirement) } };
	assert.throws(() => validateSoundscaperProject(damaged), /reserved Soundscaper audio-freeze requirement conflicts/u);
	await controller.actions.edit.undo();
	assert.equal(clipboardProject(controller.project).title, 'Dialogue edit');
	assert.deepEqual(clipboardProject(controller.project).featureRequirements, opening.featureRequirements);
	assert.equal(redundantEncodes, 0);
});

void test('an oversized inherited identifier keeps its exact derived digest without being retained', context => {
	const id = `${'🎙'.repeat(160)}-long-track-id`;
	const encode = TextEncoder.prototype.encode;
	const observed = context.mock.method(TextEncoder.prototype, 'encode', function (this: TextEncoder, input?: string) {
		return encode.call(this, input);
	});
	assert.equal(soundscaperAudioTrackFreezeRequirementId(id), expectedIdentity(id));
	assert.equal(soundscaperAudioTrackFreezeRequirementId(id), expectedIdentity(id));
	assert.throws(() => soundscaperAudioTrackFreezeRequirementId(''), /audio track ID must be nonempty/u);
	assert.equal(observed.mock.calls.filter(call => call.arguments[0] === id).length, 2);
});

function expectedIdentity(id: string): string {
	return `soundscaper.audio-track-freeze.${createHash('sha256').update(id, 'utf8').digest('hex')}`;
}

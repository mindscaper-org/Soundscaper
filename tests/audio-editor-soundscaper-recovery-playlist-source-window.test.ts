/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { readTrackPlaylists } from '../src/common/editor/track-playlist-records.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody, independentlyHashPcm } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;
const FRAMES = 64;
const ISSUE_SLOT = 'metadata.trackPlaylists[0].playlists[0].state.clips[1]';

for (const damage of ['unrelated-metadata', 'negative-source-start', 'nonpositive-source-duration', 'past-source-end',
	'past-leading-handle', 'past-trailing-handle', 'competing-clip', 'competing-bounds',
	'malformed-source-reference', 'competing-malformed-source-reference'] as const) {
	void test(`Recover Copy preserves playable dormant source windows after ${damage}`, async context => {
		const { archive, controller, store, render } = await audioRenderCustody(context);
		const sender = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); });
		const media = await Promise.all(([['take', 0.5], ['pickup', -0.5], ['guide', 0.25]] as const).map(async ([id, level]) => {
			const pcm = createFixtureSamples(FRAMES * 2, (index) => index % 16 === 0 ? -0 : level);
			const source = createAudioSource({ id, sampleRate: SAMPLE_RATE, frameCount: pcm.length, channelCount: 1,
				contentSha256: independentlyHashPcm([pcm]) });
			const writer = await sender.beginSourceWrite(source.storageKey, source);
			await writer.write([pcm]);
			await writer.commit();
			return { source, pcm };
		}));
		const [take, pickup, guide] = media;
		assert.ok(take && pickup && guide);
		const savedTake = createAudioClip({ id: 'keep-take', sourceId: take.source.id, sourceStartFrame: 16,
			sourceDurationFrames: FRAMES, timelineStartFrame: 64, durationFrames: FRAMES });
		const savedPickup = createAudioClip({ id: 'pickup-take', sourceId: pickup.source.id, sourceStartFrame: 32,
			sourceDurationFrames: FRAMES, timelineStartFrame: 192, durationFrames: FRAMES, trimStartFrames: 32, trimEndFrames: 32 });
		const guideClip = createAudioClip({ id: 'guide-line', sourceId: guide.source.id, sourceStartFrame: 16,
			sourceDurationFrames: FRAMES, timelineStartFrame: 320, durationFrames: FRAMES });
		const track = createAudioTrack({ id: 'programme', clipIds: [savedTake.id, savedPickup.id] });
		const guideTrack = createAudioTrack({ id: 'guide-track', clipIds: [guideClip.id] });
		const original = createSoundscaperProject({ id: 'saved-playlist-source-window', sampleRate: SAMPLE_RATE,
			sources: media.map(({ source }) => source), clips: [savedTake, savedPickup, guideClip], tracks: [track, guideTrack] });
		const project = applySoundscaperProjectCommand(original, { type: 'track/playlist-create', trackId: track.id,
			mode: 'empty', id: 'working', name: 'Current', originalId: 'original', originalName: 'Saved programme' });
		const exported = await archive.exportScapeProject(project, sender);
		assert.ok(exported.blob);
		const damaged = await rewriteScapeProjectDocument(exported.blob, (value: unknown) => {
			const raw = value as { metadata: { year: unknown; trackPlaylists: {
				playlists: { state: { clips: Record<string, unknown>[] } }[];
			}[] } };
			if (damage === 'unrelated-metadata') { raw.metadata.year = 2026; return; }
			const clip = raw.metadata.trackPlaylists[0]?.playlists[0]?.state.clips[1];
			assert.ok(clip);
			if (damage.endsWith('malformed-source-reference')) clip.sourceId = [pickup.source.id];
			else if (damage === 'nonpositive-source-duration') clip.sourceDurationFrames = 0;
			else if (damage === 'past-source-end' || damage === 'competing-bounds') clip.sourceStartFrame = 70;
			else if (damage === 'past-leading-handle') clip.trimStartFrames = 33;
			else if (damage === 'past-trailing-handle') clip.trimEndFrames = 33;
			else clip.sourceStartFrame = -1;
			if (damage.startsWith('competing-')) clip.id = savedTake.id;
		});
		const recovery = await controller.actions.project.openScapeFile(new File([damaged], 'Programme.sscape'), ({ kind }) => {
			assert.equal(kind, 'recovery');
			return 'copy';
		}, { recoverOnly: true });
		assert.ok(recovery && typeof recovery === 'object' && 'recoveryChanges' in recovery);
		const recoveryChanges = recovery.recoveryChanges;
		assert.ok(Array.isArray(recoveryChanges));
		const reopened = clipboardProject(controller.project);
		assert.deepEqual(clipboardProject(await store.loadProject(reopened.id)), reopened);
		assert.notEqual(reopened.id, original.id);
		assert.deepEqual(reopened.clips, [guideClip]);
		assertPcmChannelsEqual(await readCustodyPcm(store, guide.source), [guide.pcm], 'unchanged guide');
		const dormant = readTrackPlaylists(reopened)[0]?.playlists.find(({ id }) => id === 'original');
		const repairs = (recoveryChanges as readonly ProjectRecoveryChange[]).filter(({ path }) => path === ISSUE_SLOT);
		if (damage.startsWith('competing-')) {
			assert.equal(dormant, undefined);
			assert.deepEqual(repairs, []);
			return;
		}
		const untouched = damage === 'unrelated-metadata';
		const expected = untouched ? [savedTake, savedPickup] : [savedTake];
		assert.deepEqual(dormant?.state?.clips, expected);
		assert.deepEqual(repairs.map(({ path, reasonCode }) => [path, reasonCode]), untouched ? []
			: [[ISSUE_SLOT, damage === 'malformed-source-reference' ? 'clip-media-unavailable' : 'data-reset']]);
		assertPcmChannelsEqual(await readCustodyPcm(store, take.source), [take.pcm], 'stored signed-zero outtake PCM');
		if (untouched) assertPcmChannelsEqual(await readCustodyPcm(store, pickup.source), [pickup.pcm], 'stored pickup PCM');
		await controller.actions.trackPlaylists.activate(track.id, 'original');
		assert.deepEqual(clipboardProject(controller.project).clips.filter(({ id }) => id !== guideClip.id), expected);
		for (const channel of await render(384)) {
			assert.equal(channel[63], 0);
			assert.equal(channel[65], Math.fround(0.5 * Math.SQRT1_2));
			assert.equal(channel[193], untouched ? Math.fround(-0.5 * Math.SQRT1_2) : 0);
			assert.equal(channel[321], Math.fround(0.25 * Math.SQRT1_2));
		}
	});
}

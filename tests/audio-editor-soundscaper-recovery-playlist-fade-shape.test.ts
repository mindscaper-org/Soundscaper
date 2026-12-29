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
const ISSUE_SLOT = 'metadata.trackPlaylists[0].playlists[0].state.clips[0]';

for (const damage of ['incoming', 'outgoing', 'invalid-fade-length', 'competing-id'] as const) {
	void test(`recalled Recover Copy playlist preserves its saved clips after ${damage} fade-shape damage`, async context => {
		const { archive, controller, store, render } = await audioRenderCustody(context);
		const donor = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await donor.close(); });
		const pcm = createFixtureSamples(96, (index) => index === 0 ? -0 : 0.5);
		const tone = createFixtureSamples(64, (index) => index === 0 ? -0 : -0.25);
		const source = createAudioSource({ id: 'performance-body', frameCount: pcm.length, sampleRate: SAMPLE_RATE,
			channelCount: 1, contentSha256: independentlyHashPcm([pcm]) });
		const guide = createAudioSource({ id: 'tone-body', frameCount: tone.length, sampleRate: SAMPLE_RATE,
			channelCount: 1, contentSha256: independentlyHashPcm([tone]) });
		for (const [media, samples] of [[source, pcm], [guide, tone]] as const) {
			const writer = await donor.beginSourceWrite(media.storageKey, media);
			await writer.write([samples]); await writer.commit();
		}
		const take = createAudioClip({ id: 'first-take', sourceId: source.id, sourceStartFrame: 16, sourceDurationFrames: 64,
			timelineStartFrame: 64, durationFrames: 64, fadeInFrames: 16, fadeOutFrames: 16, fadeInShape: 2, fadeOutShape: 3 });
		const pickup = createAudioClip({ id: 'pickup', sourceId: source.id, timelineStartFrame: 144,
			durationFrames: 64, fadeInFrames: 8, fadeInShape: 0.5 });
		const toneClip = createAudioClip({ id: 'tone', sourceId: guide.id, timelineStartFrame: 240, durationFrames: 64 });
		const track = createAudioTrack({ id: 'voice', clipIds: [take.id, pickup.id] });
		const original = createSoundscaperProject({
			id: 'programme-playlist-fades', sampleRate: SAMPLE_RATE, sources: [source, guide], clips: [take, pickup, toneClip],
			tracks: [track, createAudioTrack({ id: 'guide', clipIds: [toneClip.id] })],
		});
		const project = applySoundscaperProjectCommand(original, { type: 'track/playlist-create', trackId: track.id,
			mode: 'empty', id: 'working', name: 'Current', originalId: 'original', originalName: 'Saved programme' });
		const saved = await archive.exportScapeProject(project, donor);
		assert.ok(saved.blob);
		const field = damage === 'outgoing' ? 'fadeOutShape' : 'fadeInShape';
		const damaged = await rewriteScapeProjectDocument(saved.blob, (document: unknown) => {
			const raw = document as { metadata: { trackPlaylists: { playlists: { state: { clips: Record<string, unknown>[] } }[] }[] } };
			const clips = raw.metadata.trackPlaylists[0]?.playlists[0]?.state.clips;
			const first = clips?.[0];
			assert.ok(clips && first);
			first[field] = damage === 'outgoing' ? 'invalid' : 0;
			if (damage === 'invalid-fade-length') first.fadeInFrames = 65;
			if (damage === 'competing-id') clips.push({ ...first, [field]: 2 });
		});
		const recovery = await controller.actions.project.openScapeFile(new File([damaged], 'Programme.sscape'), ({ kind }) => {
			assert.equal(kind, 'recovery');
			return 'copy';
		}, { recoverOnly: true });
		assert.ok(recovery && typeof recovery === 'object' && 'recoveryChanges' in recovery);
		const changes = recovery.recoveryChanges;
		assert.ok(Array.isArray(changes));
		const reopened = clipboardProject(controller.project);
		assert.deepEqual(clipboardProject(await store.loadProject(reopened.id)), reopened);
		assert.notEqual(reopened.id, original.id);
		assert.deepEqual(reopened.clips, [toneClip]);
		assertPcmChannelsEqual(await readCustodyPcm(store, guide), [tone], 'exact independent signed-zero guide');
		const dormant = readTrackPlaylists(reopened)[0]?.playlists.find(({ id }) => id === 'original');
		const reports = (changes as readonly ProjectRecoveryChange[]).filter(({ path }) =>
			path === `${ISSUE_SLOT}.fadeInShape` || path === `${ISSUE_SLOT}.fadeOutShape`);
		if (damage === 'invalid-fade-length' || damage === 'competing-id') {
			assert.equal(dormant, undefined);
			assert.deepEqual(reports, []);
			return;
		}
		const { [field]: _invalidShape, ...linear } = take;
		assert.deepEqual(dormant?.state?.clips, [linear, pickup]);
		assert.deepEqual(reports.map(({ path, reasonCode }) => [path, reasonCode]), [[`${ISSUE_SLOT}.${field}`, 'data-reset']]);
		assertPcmChannelsEqual(await readCustodyPcm(store, source), [pcm], 'exact recovered signed-zero take');
		await controller.actions.trackPlaylists.activate(track.id, 'original');
		assert.deepEqual(clipboardProject(controller.project).clips.filter(({ id }) => id !== toneClip.id), [linear, pickup]);
		const actual = await render(304);
		await controller.actions.project.open(createSoundscaperProject({ ...original, id: 'linear-reference', clips: [linear, pickup, toneClip] }));
		const expected = await render(304);
		assert.ok(expected[0]?.slice(65, 127).some(sample => sample !== 0));
		assertPcmChannelsEqual(actual, expected, 'recalled production render with the canonical linear fade');
	});
}

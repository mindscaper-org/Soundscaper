/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { readTrackPlaylists } from '../src/common/editor/track-playlist-records.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody, independentlyHashPcm } from './helpers/audio-render-custody.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

for (const damage of ['unrelated-metadata', 'zero-beat-duration', 'invalid-denominator', 'ambiguous-clip'] as const) {
	void test(`Recover Copy keeps independently playable dormant material after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); });
		const { archive, store, controller, render } = await audioRenderCustody(context);
		const originals = [
			['music', 0.5], ['outtake', -0.5], ['host', 0.25],
		] as const;
		const media = await Promise.all(originals.map(async ([id, value]) => {
			const pcm = createFixtureSamples(64, (frame) => frame === 0 ? -0 : value);
			const source = createAudioSource({ id, sampleRate: 48_000, frameCount: pcm.length, channelCount: 1,
				contentSha256: independentlyHashPcm([pcm]) });
			const writer = await sender.beginSourceWrite(source.storageKey, source);
			await writer.write([pcm]);
			await writer.commit();
			return { source, pcm };
		}));
		const [music, outtake, host] = media;
		assert.ok(music && outtake && host);
		const cue = createAudioClip({ id: 'music-cue', sourceId: music.source.id, anchor: 'musical', musicalExtent: 'beat',
			musicalStartBeat: { num: 1, den: 375 }, musicalDurationBeats: { num: 1, den: 375 }, sourceDurationFrames: 64 });
		const secondCue = createAudioClip({ id: 'outtake-cue', sourceId: outtake.source.id, anchor: 'musical', musicalExtent: 'beat',
			musicalStartBeat: { num: 1, den: 125 }, musicalDurationBeats: { num: 1, den: 375 }, sourceDurationFrames: 64 });
		const hostClip = createAudioClip({ id: 'host-clip', sourceId: host.source.id, timelineStartFrame: 320, durationFrames: 64 });
		const track = createAudioTrack({ id: 'playlist-track', clipIds: [cue.id, secondCue.id] });
		const guide = createAudioTrack({ id: 'host-track', clipIds: [hostClip.id] });
		const original = createSoundscaperProject({ id: 'playlist-beat-extent', sampleRate: 48_000,
			sources: media.map(({ source }) => source), clips: [cue, secondCue, hostClip], tracks: [track, guide] });
		const project = applySoundscaperProjectCommand(original, { type: 'track/playlist-create', trackId: track.id,
			mode: 'empty', id: 'working', name: 'Current', originalId: 'original', originalName: 'Saved programme' });
		const output = await archive.exportScapeProject(project, sender);
		assert.ok(output.blob);
		const damaged = await rewriteScapeProjectDocument(output.blob, (document: unknown) => {
			const raw = document as { metadata: { year: unknown; trackPlaylists: {
				playlists: { state: { clips: Record<string, unknown>[] } }[];
			}[] } };
			const { clips } = raw.metadata.trackPlaylists[0]!.playlists[0]!.state;
			if (damage === 'unrelated-metadata') raw.metadata.year = 2026;
			else {
				clips[1]!.musicalDurationBeats = damage === 'invalid-denominator' ? { num: 1, den: 0 } : { num: 0, den: 1 };
				if (damage === 'ambiguous-clip') clips[1]!.id = cue.id;
			}
		});
		const recovered = await archive.importScapeProject(damaged, store, { recover: true });
		const reopened: unknown = await store.loadProject(recovered.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(reopened.clips, [hostClip]);
		assertPcmChannelsEqual(await readCustodyPcm(store, host.source), [host.pcm]);
		const dormant = readTrackPlaylists(reopened)[0]?.playlists.find(({ id }) => id === 'original');
		const reports = (recovered.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(({ path }) => path.endsWith('.state.clips[1]')) ?? [];
		if (damage === 'ambiguous-clip') {
			assert.equal(dormant, undefined);
			assert.deepEqual(reports, []);
			return;
		}
		const untouched = damage === 'unrelated-metadata';
		assert.deepEqual(dormant?.state?.clips, untouched ? [cue, secondCue] : [cue]);
		assert.deepEqual(reports.map(({ path, reasonCode }) => [path, reasonCode]), untouched ? []
			: [['metadata.trackPlaylists[0].playlists[0].state.clips[1]', 'data-reset']]);
		assertPcmChannelsEqual(await readCustodyPcm(store, music.source), [music.pcm], 'retained dormant PCM');
		await controller.actions.project.open(reopened);
		await controller.actions.trackPlaylists.activate(track.id, 'original');
		const active: unknown = controller.project;
		assert.ok(validateSoundscaperProject(active));
		assert.deepEqual(active.clips.filter(({ id }) => id !== hostClip.id), untouched ? [cue, secondCue] : [cue]);
		const rendered = await render(384);
		for (const pcm of rendered) {
			assert.equal(pcm[63], 0);
			assert.equal(pcm[96], Math.fround(0.5 * Math.SQRT1_2));
			assert.equal(pcm[128], 0);
			assert.equal(pcm[224], untouched ? Math.fround(-0.5 * Math.SQRT1_2) : 0);
			assert.equal(pcm[352], Math.fround(0.25 * Math.SQRT1_2));
		}
	});
}

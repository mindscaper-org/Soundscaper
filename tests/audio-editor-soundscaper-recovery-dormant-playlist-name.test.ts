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
import { audioRenderCustody, independentlyHashPcm } from './helpers/audio-render-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;
const PUBLISHED = createFixtureSamples(64, (frame) => frame === 0 ? -0 : 0.5);
const ALTERNATE = createFixtureSamples(64, (frame) => frame === 0 ? -0 : -0.25);
const HOST = createFixtureSamples(64, (frame) => frame === 0 ? -0 : 0.375);
const CLIP_STARTS = [24, 160, 256] as const;

for (const damage of ['unrelated-metadata', 'missing-name', 'invalid-name', 'duplicate-id', 'duplicate-collection', 'missing-state',
	'invalid-placement', 'bad-source-digest', 'large-missing-name', 'large-duplicate-id'] as const) {
	void test(`A real Recover Copy recalls the saved dormant playlist after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); });
		const { archive, store, controller, render } = await audioRenderCustody(context);
		const sources = ([['published-source', PUBLISHED], ['alternate-source', ALTERNATE], ['host-source', HOST]] as const)
			.map(([id, pcm]) => createAudioSource({ id, sampleRate: SAMPLE_RATE, frameCount: pcm.length, channelCount: 1,
				contentSha256: independentlyHashPcm([pcm]) }));
		const [publishedAudio, alternateAudio, hostAudio] = sources;
		assert.ok(publishedAudio && alternateAudio && hostAudio);
		for (const [source, pcm] of [[publishedAudio, PUBLISHED], [alternateAudio, ALTERNATE], [hostAudio, HOST]] as const) {
			const writer = await sender.beginSourceWrite(source.storageKey, source);
			await writer.write([pcm]);
			await writer.commit();
		}
		const [publishedClip, alternateClip, hostClip] = sources.map((source, index) => createAudioClip({
			id: `${source.id}-clip`, sourceId: source.id, durationFrames: source.frameCount, timelineStartFrame: CLIP_STARTS[index]!,
		}));
		assert.ok(publishedClip && alternateClip && hostClip);
		const voice = createAudioTrack({ id: 'voice', clipIds: [publishedClip.id] });
		const host = createAudioTrack({ id: 'host', clipIds: [hostClip.id] });
		let project = createSoundscaperProject({ id: 'recover-dormant-playlist-display-name', sampleRate: SAMPLE_RATE,
			sources, tracks: [voice, host], clips: [publishedClip, hostClip] });
		const createPlaylist = { type: 'track/playlist-create', trackId: voice.id, mode: 'empty',
			originalId: 'published', originalName: 'Broadcast edit' } as const;
		project = applySoundscaperProjectCommand(project, { ...createPlaylist, id: 'alternate', name: 'Alternate take' });
		project = applySoundscaperProjectCommand(project, { type: 'clip/add', trackId: voice.id, clip: alternateClip });
		project = applySoundscaperProjectCommand(project, { ...createPlaylist, id: 'working', name: 'Current edit' });
		const original = readTrackPlaylists(project)[0];
		assert.ok(original);
		const [published, alternate, working] = original.playlists;
		assert.ok(published?.state && alternate?.state && working && working.state === null);
		const large = damage.startsWith('large-');
		const siblings = large ? createFixtureArray(44, (index) => ({
			...alternate, id: `alternate-${String(index)}`, name: `Alternate edit ${String(index)}`,
		})) : [];
		const saved = { ...original, playlists: [...original.playlists, ...siblings] };
		if (large) {
			const expanded = { ...project, metadata: { ...project.metadata, trackPlaylists: [saved] } };
			assert.ok(validateSoundscaperProject(expanded));
			project = expanded;
		}
		const competitor = { ...alternate, state: alternate.state, id: published.id, name: 'Original conflicting identity' };
		const exported = await archive.exportScapeProject(project, sender);
		assert.ok(exported.blob);
		assert.ok(exported.manifest.assets.some(asset => asset.sourceId === publishedAudio.id), 'the dormant body exists in the source archive');
		const input = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { sources: Record<string, unknown>[]; metadata: { year?: unknown;
				trackPlaylists: { trackId: string; activeId: string;
					playlists: { id?: unknown; name?: unknown; state?: { clips: readonly Record<string, unknown>[] } | null }[] }[] } };
			const playlists = raw.metadata.trackPlaylists[0]!.playlists;
			const target = playlists[0]!;
			if (damage === 'unrelated-metadata') raw.metadata.year = 2026;
			else {
				if (damage === 'invalid-name') target.name = '  ';
				else delete target.name;
				if (damage === 'duplicate-id') playlists.push(competitor);
				if (damage === 'large-duplicate-id') playlists.splice(22, 0, { ...competitor, id: alternate.id });
				if (damage === 'duplicate-collection') raw.metadata.trackPlaylists.push({ ...saved, playlists: [competitor, working] });
				if (damage === 'missing-state') delete target.state;
				if (damage === 'invalid-placement') target.state!.clips[0]!.timelineStartFrame = -1;
				if (damage === 'bad-source-digest') raw.sources.find(source => source.id === publishedAudio.id)!.contentSha256 = 'f'.repeat(64);
			}
		});
		const clone = globalThis.structuredClone;
		let recoveryCopies = 0;
		const observed = context.mock.method(globalThis, 'structuredClone', <Value>(value: Value, options?: StructuredSerializeOptions): Value => {
			const draft = value as { id?: unknown; metadata?: { trackPlaylists?: unknown } } | null;
			if (draft?.id === project.id && Array.isArray(draft.metadata?.trackPlaylists)) recoveryCopies += 1;
			return clone(value, options);
		});
		const result = await archive.importScapeProject(input, store, { recover: true });
		observed.mock.restore();
		const reopened: unknown = await store.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(reopened.clips, project.clips);
		assert.deepEqual(reopened.tracks, project.tracks);
		const repaired = damage === 'missing-name' || damage === 'invalid-name' || large;
		const keepsPublished = repaired || damage === 'unrelated-metadata';
		const expected = keepsPublished ? [repaired ? { ...published, name: 'Recovered playlist' } : published, alternate, working, ...siblings]
			: damage === 'duplicate-id' ? [alternate, working, competitor] : [alternate, working];
		assert.deepEqual(readTrackPlaylists(reopened), [{ ...saved, playlists: expected }]);
		assert.deepEqual(reopened.sources, keepsPublished ? sources : sources.slice(1));
		assertPcmChannelsEqual(await readCustodyPcm(store, alternateAudio), [ALTERNATE]);
		assertPcmChannelsEqual(await readCustodyPcm(store, hostAudio), [HOST]);
		if (keepsPublished) assertPcmChannelsEqual(await readCustodyPcm(store, publishedAudio), [PUBLISHED]);
		if (damage === 'bad-source-digest') assert.equal(await store.getSourceMetadata(publishedAudio.storageKey), null);
		const report = (result.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(change => change.path.endsWith('.name')) ?? [];
		assert.deepEqual(report.map(({ path, reasonCode }) => [path, reasonCode]), repaired
			? [['metadata.trackPlaylists[0].playlists[0].name', 'data-reset']] : []);
		if (damage === 'large-duplicate-id') {
			const duplicate = (result.recoveryChanges as readonly ProjectRecoveryChange[]).find(change => change.path === 'metadata.trackPlaylists[0].playlists[22]');
			assert.match(duplicate?.reason ?? '', /Duplicate playlist ID/u);
		}
		await controller.actions.project.open(reopened);
		await controller.actions.trackPlaylists.activate(voice.id, keepsPublished ? published.id : alternate.id);
		const active: unknown = controller.project;
		assert.ok(validateSoundscaperProject(active));
		assert.deepEqual(active.clips.filter(clip => clip.id !== hostClip.id), [keepsPublished ? publishedClip : alternateClip]);
		const output = await render(320);
		for (const channel of output) {
			assert.ok(channel[272]! > 0.1, 'the unaffected host remains audible');
			if (keepsPublished) assert.ok(channel[40]! > 0.2 && channel[176] === 0, 'ordinary recall plays the verified published arrangement');
			else assert.ok(channel[40] === 0 && channel[176]! < -0.1, 'ordinary recall plays the verified sibling arrangement');
		}
		if (large) assert.ok(recoveryCopies <= (damage === 'large-duplicate-id' ? 20 : 8), `copied ${String(recoveryCopies)} playlist documents`);
	});
}

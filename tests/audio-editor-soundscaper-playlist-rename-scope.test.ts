/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { readTrackPlaylists } from '../src/common/editor/track-playlist-records.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('renaming a recalled Scape playlist only reads its previous name after shared command admission', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, store } = fixture;
	const sampleRate = 48_000;
	const activePcm = Float32Array.of(0, 0.125, -0.5, 0.25, 0.75, -0.25, 0.5, -0.125);
	const alternatePcm = Float32Array.of(-0, -0.375, 0.125, 0.625, -0.25, 0.5, 0.125, -0.5);
	const guidePcm = Float32Array.of(-0, 0.25, 0.125, -0.375, 0.5, -0.25, 0.25, -0.125);
	const activeSource = createAudioSource({ id: 'active-dialogue', frameCount: activePcm.length, sampleRate, channelCount: 1 });
	const alternateSource = createAudioSource({ id: 'alternate-dialogue', frameCount: alternatePcm.length, sampleRate, channelCount: 1 });
	const guideSource = createAudioSource({ id: 'dormant-guide', frameCount: guidePcm.length, sampleRate, channelCount: 1 });
	const active = createAudioClip({ id: 'active-voice', sourceId: activeSource.id, timelineStartFrame: 0, durationFrames: 8 });
	const alternate = createAudioClip({ id: 'alternate-voice', sourceId: alternateSource.id, timelineStartFrame: 24, durationFrames: 8 });
	const guides = createFixtureArray(64, (index) => createAudioClip({ id: `guide-note-${String(index)}`,
		sourceId: guideSource.id, timelineStartFrame: index * 16, durationFrames: 8 }));
	const voiceTrack = createAudioTrack({ id: 'voice', clipIds: [active.id] });
	const guideTrack = createAudioTrack({ id: 'guide' });
	const base = createSoundscaperProject({ id: 'rename-reopened-playlist', sampleRate,
		sources: [activeSource, alternateSource, guideSource], clips: [active], tracks: [voiceTrack, guideTrack],
	});
	const project = { ...base,
		metadata: { ...base.metadata, trackPlaylists: [
			{ trackId: voiceTrack.id, activeId: 'live', playlists: [
				{ id: 'live', name: 'Current cut', state: null },
				{ id: 'alternate', name: 'Alternate take', state: { clips: [alternate], takeGroups: [] } },
			] },
			{ trackId: guideTrack.id, activeId: 'guide-empty', playlists: [
				{ id: 'guide-empty', name: 'Guide muted', state: null },
				{ id: 'guide-notes', name: 'Guide notes', state: { clips: guides, takeGroups: [] } },
			] },
		] },
	};
	await fixture.open(project, new Map([[activeSource.id, [activePcm]], [alternateSource.id, [alternatePcm]], [guideSource.id, [guidePcm]]]));
	const opening = clipboardProject(controller.project);
	const playlists = readTrackPlaylists(opening);
	const originalGet = Object.getOwnPropertyDescriptor;
	const countGuideReads = (edit: () => void): number => {
		let scans = 0;
		const stackLimit = Error.stackTraceLimit;
		const observed = context.mock.method(Object, 'getOwnPropertyDescriptor', (value: object, key: PropertyKey) => {
			if (key === 'length' && Array.isArray(value) && value.length === guides.length
				&& originalGet(value[0] as object, 'id')?.value === guides[0]?.id) {
				const stack = new Error().stack ?? '';
				if (stack.includes('at readClosedDomainArray') && stack.includes('at applyTrackPlaylistCommandDraft')) ++scans;
			}
			return originalGet(value, key);
		});
		Error.stackTraceLimit = 32;
		try { edit(); } finally { Error.stackTraceLimit = stackLimit; observed.mock.restore(); }
		return scans;
	};
	const sameNameScans = countGuideReads(() => controller.actions.trackPlaylists.rename(voiceTrack.id, 'alternate', ' Alternate take '));
	assert.deepEqual(controller.project, opening);
	assert.equal(controller.getSnapshot().history?.canUndo, false);
	assert.deepEqual(readTrackPlaylists(controller.project), playlists);
	const renameScans = countGuideReads(() => controller.actions.trackPlaylists.rename(voiceTrack.id, 'alternate', ' Reviewed cut '));
	const edited = clipboardProject(controller.project);
	assert.equal(edited.revision, opening.revision + 1);
	const updated = readTrackPlaylists(edited);
	assert.equal(updated.find(collection => collection.trackId === voiceTrack.id)?.playlists.at(-1)?.name, 'Reviewed cut');
	assert.deepEqual(updated.find(collection => collection.trackId === guideTrack.id), playlists.find(collection => collection.trackId === guideTrack.id));
	assert.deepEqual(edited.clips, opening.clips);
	controller.actions.edit.undo();
	assert.deepEqual(readTrackPlaylists(controller.project), playlists);
	controller.actions.edit.redo();
	assert.deepEqual(readTrackPlaylists(controller.project), updated);
	await controller.actions.trackPlaylists.activate(voiceTrack.id, 'alternate');
	assert.deepEqual(clipboardProject(controller.project).clips, [alternate]);
	assertPcmChannelsEqual(await readCustodyPcm(store, alternateSource), [alternatePcm], 'recalled dialogue');
	assertPcmChannelsEqual(await readCustodyPcm(store, guideSource), [guidePcm], 'independent guide');
	assert.throws(() => controller.actions.trackPlaylists.rename(voiceTrack.id, 'unavailable', 'Reviewed cut'), /Unknown track playlist/u);
	controller.actions.edit.commit({ type: 'track/update', trackId: voiceTrack.id, changes: { locked: true } });
	assert.throws(() => controller.actions.trackPlaylists.rename(voiceTrack.id, 'alternate', 'Reviewed cut'), /playlist track is locked/iu);
	assert.deepEqual([sameNameScans, renameScans], [2, 2]);
});

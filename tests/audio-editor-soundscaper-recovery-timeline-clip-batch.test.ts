/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { restoreSoundscaperRecoveryClipGroups } from '../src/soundscaper/editor-project-recovery-clip-groups.ts';
import { repairSoundscaperProject } from '../src/soundscaper/editor-project-recovery-repair.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

for (const damage of ['duration', 'duplicate-id'] as const) {
	void test(`clip recovery batches intact runs around one damaged ${damage}`, context => {
		const clipCount = 192;
		const damagedIndex = 95;
		const source = createAudioSource({ id: 'recording', frameCount: 48_000, channelCount: 1 });
		const clips = createFixtureArray(clipCount, (index) => createAudioClip({
			id: `clip-${String(index)}`, sourceId: source.id, durationFrames: 64, timelineStartFrame: index * 64,
		}));
		const tracks = createFixtureArray(8, (index) => createAudioTrack({
			id: `track-${String(index)}`, clipIds: clips.slice(index * 24, (index + 1) * 24).map(clip => clip.id),
		}));
		const original = createSoundscaperProject({ id: 'recover-timeline-clip-runs', sources: [source], clips, tracks });
		const clipId = original.clips[damagedIndex]?.id;
		const priorId = original.clips[4]?.id;
		assert.ok(clipId && priorId);
		const damaged = { ...original, clips: original.clips.map((clip, index) => {
			if (index !== damagedIndex) return clip;
			return damage === 'duration' ? { ...clip, durationFrames: -1 } : { ...clip, id: priorId };
		}) };
		const clipCounts: number[] = [];
		const clone = globalThis.structuredClone;
		const observation = context.mock.method(globalThis, 'structuredClone', <Value>(value: Value, options?: StructuredSerializeOptions): Value => {
			if (value && typeof value === 'object' && 'id' in value && value.id === original.id
				&& 'clips' in value && Array.isArray(value.clips)) clipCounts.push(value.clips.length);
			return clone(value, options);
		});
		try {
			const recovered = repairSoundscaperProject(damaged, new Set([source.id]));
			assert.deepEqual(recovered.project.clips, original.clips.filter((_, index) => index !== damagedIndex));
			assert.deepEqual(recovered.project.tracks, original.tracks.map(track => {
				assert.ok(Array.isArray(track.clipIds));
				return { ...track, clipIds: track.clipIds.filter((id: unknown) => id !== clipId) };
			}));
			assert.deepEqual(recovered.project.sources, original.sources);
			const clipChanges = recovered.changes.filter(change => change.path.startsWith('clips['));
			assert.deepEqual(clipChanges.map(({ path, reasonCode }) => [path, reasonCode]), [['clips[95]', 'data-reset']]);
			assert.match(clipChanges[0]?.reason ?? '', damage === 'duration' ? /durationFrames/u : /duplicate/iu);
			const intermediate = clipCounts.filter(size => size > 0 && size < clipCount - 1);
			assert.ok(intermediate.length <= 30, `cloned ${String(intermediate.length)} partial timeline drafts`);
		} finally { observation.mock.restore(); }
	});
}

void test('fallback batches preserve the admission order of an interleaved camera pair and independent clips', () => {
	const before = createFixtureArray(10, (index) => ({ id: `before-${String(index)}` }));
	const after = createFixtureArray(10, (index) => ({ id: `after-${String(index)}` }));
	const picture = { id: 'picture', avLinkId: 'camera' };
	const sound = { id: 'sound', avLinkId: 'camera' };
	const music = { id: 'music' };
	const invalid = { id: 'invalid' };
	const tracks = [
		{ id: 'picture-track', clipIds: [picture.id] },
		{ id: 'audio-track', clipIds: [...before, music, sound, invalid, ...after].reverse().map(clip => clip.id) },
	];
	const clips = [...before, picture, music, sound, invalid, ...after];
	const diagnostics: string[] = [];
	const admissions: string[][] = [];
	let draft: Record<string, unknown> = { tracks: tracks.map(track => ({ ...track, clipIds: [] })), clips: [] };
	restoreSoundscaperRecoveryClipGroups({ tracks, clips }, new Set(tracks.map(track => track.id)), (path, update, _relationships, report) => {
		const next = structuredClone(draft);
		update(next);
		const ids = (next.clips as ReadonlyArray<{ id: string }>).map(clip => clip.id);
		if (ids.includes(invalid.id)) {
			if (report) diagnostics.push(path);
			return false;
		}
		assert.equal(ids.includes(picture.id), ids.includes(sound.id), 'the camera pair must be admitted together');
		const prior = draft.clips as readonly unknown[];
		admissions.push(ids.slice(prior.length));
		draft = next;
		return true;
	}, path => assert.fail(`Unexpected ownership report at ${path}`));
	assert.deepEqual(draft.clips, [...before, picture, sound, music, ...after]);
	assert.deepEqual(draft.tracks, tracks.map(track => ({ ...track, clipIds: track.clipIds.filter(id => id !== invalid.id) })));
	assert.deepEqual(admissions.find(ids => ids.includes(picture.id)), [picture.id, sound.id]);
	assert.deepEqual(diagnostics, ['clips[13]']);
});

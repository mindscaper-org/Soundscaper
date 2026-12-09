/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createFramescaperFixtureController } from './helpers/framescaper-controller-project-fixture.ts';
import { createFramescaperBaselineImageFixture } from './helpers/framescaper-baseline-image-fixture.ts';
import { createFramescaperEditorProjectEnvironment } from '../src/framescaper/editor-project-environment.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { applyFramescaperProjectCommand } from '../src/framescaper/editor-project-commands.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import type { FramescaperProjectTimelineImage } from '../src/framescaper/editor-project-timeline-image.ts';
import { prepareTimelineNativeRangeCommand } from '../src/framescaper/editor-timeline-native-overwrite-command.ts';

async function openImageProject() {
	const environment = await createFramescaperEditorProjectEnvironment({ storeOptions: {
		indexedDB: createInstrumentedIndexedDB() as unknown as IDBFactory, preferOpfs: false,
		storageManager: { estimate: async () => ({ usage: 0, quota: 1024 ** 3 }),
			persisted: async () => true, persist: async () => true } as unknown as StorageManager,
	} });
	const { project, clip, source, bytes } = createFramescaperBaselineImageFixture({ imageOnly: true });
	const trackId = 'video-track';
	const placement = { scope: 'timeline', trackId };
	const base = applyFramescaperProjectCommand(PROFILE, project, { type: 'batch', commands: [{
		type: 'image-clip/set', clipId: clip.id, expectedClip: clip, expectedPlacement: placement, clip: null, placement: null,
	}, { type: 'image-source/set', sourceId: source.id, expectedSource: source, source: null }] });
	assert.ok(await environment.createProjectIfAbsent(base));
	const authored = applyFramescaperProjectCommand(PROFILE, base, { type: 'batch', commands: [{
		type: 'image-source/set', sourceId: source.id, expectedSource: null, source,
	}, { type: 'image-clip/set', clipId: clip.id, expectedClip: null, expectedPlacement: null, clip, placement }] });
	assert.ok(await environment.timelineImages.publishIfCurrent({ expected: base, project: authored, bytes }));
	const controller = await createFramescaperFixtureController(environment, project.id);
	await controller.ready;
	return { controller, clip, trackId, async dispose() { await controller.dispose(); await environment.close(); } };
}

test('Edit > Delete and leave gap removes the selected interval inside an animated image', async () => {
	const fixture = await openImageProject();
	const { controller, clip, trackId } = fixture;
	try {
		controller.actions.timeline.setSelection(48_000, 96_000, { trackIds: [trackId] });
		controller.actions.edit.deleteLeaveGap();
		const survivors = controller.project?.clips.filter(item => item.kind === 'image') ?? [];
		assert.deepEqual(survivors.map(item => [item.sequenceStartFrame, item.sequenceFrameCount, item.sourceStartTicks]),
			[[0, 10, '0'], [20, 130, '2000000']]);
		controller.actions.edit.undo();
		assert.deepEqual(controller.project?.clips.find(item => item.id === clip.id), clip);
	} finally { await fixture.dispose(); }
});

test('Edit > Trim Outside Selection keeps just the selected animated image interval', async () => {
	const fixture = await openImageProject();
	const { controller, clip, trackId } = fixture;
	try {
		controller.actions.timeline.setSelection(48_000, 96_000, { trackIds: [trackId] });
		controller.actions.edit.trimOutsideSelection();
		assert.deepEqual(controller.project?.clips.find(item => item.id === clip.id), {
			...clip, sequenceStartFrame: 10, sequenceFrameCount: 10, sourceStartTicks: '1000000',
		});
	} finally { await fixture.dispose(); }
});

test('a range edit resolves its clock once for all native pictures on a sequence', () => {
	const { project, clip } = createFramescaperBaselineImageFixture({ imageOnly: true });
	const base = project as unknown as FramescaperProjectTimelineImage;
	const owner = base.tracks.find(track => Array.isArray(track.clipIds) && track.clipIds.includes(clip.id));
	assert.ok(owner);
	const clips = Array.from({ length: 64 }, (_, index) => ({
		...clip, id: `image-${index}`, sequenceStartFrame: 150 * (index + 1),
	}));
	let clockLookups = 0;
	const sequences = new Proxy(base.sequences, {
		get(target, property, receiver) {
			if (property === 'find') clockLookups += 1;
			return Reflect.get(target, property, receiver);
		},
	});
	const command = {
		type: 'range/lift-delete' as const, trackIds: [owner.id], startFrame: 48_000, endFrame: 96_000,
	};
	const result = prepareTimelineNativeRangeCommand({
		...base, clips, sequences, tracks: [{ ...owner, clipIds: clips.map(({ id }) => id) }],
	}, command);

	assert.equal(result, command);
	assert.equal(clockLookups, 1);
});

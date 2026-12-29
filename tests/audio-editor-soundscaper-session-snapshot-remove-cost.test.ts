/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { readSessionSnapshots } from '../src/common/editor/session-snapshots.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;
const ARRANGEMENT_CLIPS = 256;
const RETIRED = 'dense-arrangement';
const SURVIVOR = 'compact-arrangement';
const DATE = '2026-12-01T10:00:00.000Z';

void test('removing a saved arrangement skips cloning its retired state after a real Scape reopen', async context => {
	const f = await audioRenderCustody(context);
	const samples = Float32Array.of(0.125, -0, -0.5, 0.25);
	const source = createAudioSource({ id: 'snapshot-voice', sampleRate: SAMPLE_RATE, frameCount: samples.length, channelCount: 1 });
	const guide = createAudioClip({ id: 'guide', sourceId: source.id, durationFrames: samples.length });
	const arrangement = createFixtureArray(ARRANGEMENT_CLIPS, (index) => createAudioClip({
		id: `edit-${index}`, sourceId: source.id, timelineStartFrame: 16 + index * 64, durationFrames: samples.length,
	}));
	const clipIds = arrangement.map(({ id }) => id);
	let project = createSoundscaperProject({ id: 'remove-stored-arrangements', sampleRate: SAMPLE_RATE, sources: [source],
		clips: [guide, ...arrangement], tracks: [createAudioTrack({ id: 'voice', clipIds: [guide.id, ...clipIds] })],
	});
	project = applySoundscaperProjectCommand(project, { type: 'project/snapshot-create', id: RETIRED, name: 'Dense arrangement', createdAt: DATE });
	project = applySoundscaperProjectCommand(project, { type: 'clip/remove-many', clipIds, rippleMode: 'none' });
	project = applySoundscaperProjectCommand(project, { type: 'project/snapshot-create', id: SURVIVOR, name: 'Compact arrangement', createdAt: DATE });
	project = { ...project, metadata: { ...project.metadata,
		sessionSnapshots: readSessionSnapshots(project).map(snapshot => ({ ...snapshot, sourceBindings: {} })),
	} };
	await f.open(project, new Map([[source.id, [samples]]]));
	const opening = clipboardProject(f.controller.project);
	const saved = readSessionSnapshots(opening);
	assert.deepEqual(saved.map(({ id }) => id), [RETIRED, SURVIVOR]);
	assert.deepEqual(opening.clips.map(({ id }) => id), [guide.id]);
	const [retired, survivor] = saved;
	assert.ok(retired && survivor);
	assert.ok(Array.isArray(retired.state.clips));
	assert.equal(retired.state.clips.length, ARRANGEMENT_CLIPS + 1);

	const session = f.controller.actions.sessionSnapshots;
	assert.throws(() => session.remove('missing'), /unknown session snapshot/iu);
	assert.deepEqual(clipboardProject(f.controller.project), opening);
	const clone = globalThis.structuredClone;
	let copiedRetiredRecords = 0;
	const observation = context.mock.method(globalThis, 'structuredClone', <Value>(value: Value, options?: StructuredSerializeOptions): Value => {
		if (new Error().stack?.includes('at applySoundscaperProjectCommand')) {
			const clips = readSessionSnapshots(value).find(({ id }) => id === RETIRED)?.state.clips;
			if (Array.isArray(clips)) copiedRetiredRecords += clips.length;
		}
		return clone(value, options);
	});
	try { session.remove(RETIRED); }
	finally { observation.mock.restore(); }

	const removed = clipboardProject(f.controller.project);
	assert.equal(removed.revision, opening.revision + 1);
	assert.deepEqual(removed.clips, opening.clips);
	assert.deepEqual(removed.sources, opening.sources);
	assert.deepEqual(readSessionSnapshots(removed), [survivor]);
	assertPcmChannelsEqual(await readCustodyPcm(f.store, source), [samples], 'retained signed-zero PCM');
	await f.controller.actions.edit.undo();
	assert.deepEqual(readSessionSnapshots(f.controller.project), saved);
	await f.controller.actions.edit.redo();
	assert.deepEqual(readSessionSnapshots(f.controller.project), [survivor]);
	await session.restore(SURVIVOR);
	assert.deepEqual(clipboardProject(f.controller.project).clips, opening.clips);
	assertPcmChannelsEqual(await readCustodyPcm(f.store, source), [samples], 'restored signed-zero PCM');
	assert.equal(copiedRetiredRecords, 0, 'retired clip records copied by Remove');
});

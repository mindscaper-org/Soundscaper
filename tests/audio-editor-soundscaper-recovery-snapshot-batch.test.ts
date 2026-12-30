/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { captureSessionSnapshot, readSessionSnapshots } from '../src/common/editor/session-snapshots.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';
import { isNonEmptyArray } from '../src/common/foundation/array-admission.ts';

const NOW = '2026-12-13T04:00:00.000Z';

for (const damage of ['invalid-name', 'invalid-state', 'duplicate-id'] as const) {
	void test(`Recover Copy admits intact snapshot runs in saved order after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); });
		const { archive, store, controller, render } = await audioRenderCustody(context);
		const media = await Promise.all(([['earlier', 0.5], ['current', -0.25]] as const).map(async ([id, sample]) => {
			const pcm = createFixtureSamples(64, (frame) => frame === 0 ? -0 : sample);
			const source = createAudioSource({ id, sampleRate: 48_000, frameCount: pcm.length, channelCount: 1 });
			const clip = createAudioClip({ id: 'editorial-clip', sourceId: source.id, durationFrames: pcm.length });
			const writer = await sender.beginSourceWrite(source.storageKey, source);
			await writer.write([pcm]);
			await writer.commit();
			return { source, clip, pcm };
		}));
		const [earlier, current] = media;
		assert.ok(earlier && current);
		const savedBase = createSoundscaperProject({ id: 'snapshot-batch-recovery', sampleRate: 48_000, now: NOW,
			sources: [earlier.source, current.source], clips: [current.clip],
			tracks: [createAudioTrack({ id: 'dialogue', clipIds: [current.clip.id] })],
		});
		const snapshots = createFixtureArray(48, (index) => {
			const { clip, source } = index % 2 ? earlier : current;
			return captureSessionSnapshot({ ...savedBase, clips: [clip] },
				{ id: `take-${index}`, name: `Take ${index}`, createdAt: NOW }, [source.id]);
		});
		const project = { ...savedBase, metadata: { ...savedBase.metadata, sessionSnapshots: snapshots } };
		assert.ok(validateSoundscaperProject(project));
		const original = await archive.exportScapeProject(project, sender);
		assert.ok(original.blob);
		const damagedSlot = 23;
		const input = await rewriteScapeProjectDocument(original.blob, (document: unknown) => {
			const { metadata } = document as { metadata: { sessionSnapshots: {
				id: string; name: unknown; state: { clips: { durationFrames: number }[] };
			}[] } };
			const entry = metadata.sessionSnapshots[damagedSlot]!;
			if (damage === 'invalid-name') entry.name = null;
			if (damage === 'invalid-state') entry.state.clips[0]!.durationFrames = -1;
			if (damage === 'duplicate-id') entry.id = snapshots[0]!.id;
		});
		const copy = globalThis.structuredClone;
		let partialDrafts = 0;
		const observer = context.mock.method(globalThis, 'structuredClone', <Value>(value: Value, options?: StructuredSerializeOptions): Value => {
			const draft = value as { id?: unknown; metadata?: { sessionSnapshots?: unknown } } | null;
			const items = draft?.metadata?.sessionSnapshots;
			if (draft?.id === project.id && isNonEmptyArray(items) && items.length < snapshots.length
				&& new Error().stack?.includes('at attempt')) partialDrafts += 1;
			return copy(value, options);
		});
		const result = await (async () => {
			try { return await archive.importScapeProject(input, store, { recover: true }); }
			finally { observer.mock.restore(); }
		})();
		const reopened: unknown = await store.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(reopened.clips, [current.clip]);
		const expected = snapshots.flatMap((snapshot, index) => index === damagedSlot && damage !== 'invalid-name' ? [] : [{
			...snapshot, name: index === damagedSlot ? snapshot.id : snapshot.name, sourceBindings: {},
		}]);
		assert.deepEqual(readSessionSnapshots(reopened), expected);
		const reports = (result.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(({ path }) => path.endsWith('.name')) ?? [];
		assert.deepEqual(reports.map(({ path, reasonCode }) => [path, reasonCode]), damage === 'invalid-name'
			? [['metadata.sessionSnapshots[23].name', 'data-reset']] : []);
		assertPcmChannelsEqual(await readCustodyPcm(store, earlier.source), [earlier.pcm], 'earlier snapshot PCM');
		assertPcmChannelsEqual(await readCustodyPcm(store, current.source), [current.pcm], 'current PCM');
		await controller.actions.project.open(reopened);
		controller.actions.edit.commit({ type: 'project/snapshot-restore', id: 'take-47' });
		const recalled: unknown = controller.project;
		assert.ok(validateSoundscaperProject(recalled));
		assert.deepEqual(recalled.clips, [earlier.clip]);
		assert.deepEqual((await render(64)).map(channel => channel[32]), [Math.fround(0.5 * Math.SQRT1_2), Math.fround(0.5 * Math.SQRT1_2)]);
		context.diagnostic(`${partialDrafts} partial session snapshot drafts`);
		assert.ok(partialDrafts <= 20, 'independent valid snapshots should be admitted in runs');
	});
}

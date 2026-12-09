/* SPDX-License-Identifier: AGPL-3.0-only */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMotionscaperHistory } from '../src/motionscaper/editor-project-commands.ts';
import { createMotionLayer, createMotionscaperProject } from '../src/motionscaper/editor-project.ts';
import { MotionscaperDocumentSession } from '../src/motionscaper/editor-document-session.ts';
import { createMotionscaperLayerCommands } from '../src/motionscaper/editor-layer-commands.ts';
import { createMotionscaperProjectStore } from '../src/motionscaper/editor-project-store.ts';
import { deferred } from './helpers/async-test-control.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
const settings = { title: 'Original', width: 64, height: 64, frameRate: { num: 30, den: 1 }, durationFrames: 60 };
test('prepared history transitions leave history untouched and reject stale or repeated acceptance', () => {
	const history = createMotionscaperHistory(createMotionscaperProject({ ...settings, id: 'p', compositionId: 'c' }));
	assert.equal(history.prepareUndo(), null); assert.equal(history.prepareRedo(), null);
	history.commit([{ type: 'project/rename', title: 'Edited' }]); const edited = history.snapshot(); const prepared = history.prepareUndo()!;
	assert.equal(prepared.project.title, 'Original'); assert.equal(prepared.project.revision, 2); assert.deepEqual(history.snapshot(), edited);
	prepared.accept(); assert.equal(history.snapshot().project, prepared.project); assert.equal(history.snapshot().canRedo, true);
	assert.throws(() => prepared.accept(), /stale|changed|accepted/iu);
	const redo = history.prepareRedo()!; history.commit([{ type: 'project/rename', title: 'Intervening' }]); assert.throws(() => redo.accept(), /stale|changed/iu);
	assert.equal(history.snapshot().project.title, 'Intervening'); assert.equal(history.snapshot().canRedo, false);
});

test('a prepared commit owns its candidate until acceptance and rejects stale or repeated use', () => {
	const history = createMotionscaperHistory(createMotionscaperProject({ ...settings, id: 'p', compositionId: 'c' }));
	history.commit([{ type: 'project/rename', title: 'Earlier edit' }]);
	history.undo();
	const before = history.snapshot();
	const stale = history.prepareCommit([{ type: 'project/rename', title: 'Stale edit' }]);
	const prepared = history.prepareCommit([{ type: 'project/rename', title: 'Accepted edit' }]);
	assert.deepEqual(history.snapshot(), before);
	assert.equal(history.snapshot().canRedo, true);
	assert.equal(prepared.project.revision, before.project.revision + 1);
	assert.equal(prepared.accept(), prepared.project);
	assert.equal(history.snapshot().canRedo, false);
	assert.throws(() => prepared.accept(), /stale|changed/iu);
	assert.throws(() => stale.accept(), /stale|changed/iu);
	assert.equal(history.snapshot().project, prepared.project);
});

test('Timeline publishes the exact recovery candidate after one document transaction application', { timeout: 10000 }, async () => {
	const indexedDB = createInstrumentedIndexedDB();
	const store = createMotionscaperProjectStore({ indexedDB: indexedDB as unknown as IDBFactory });
	const session = new MotionscaperDocumentSession(store);
	const entered = deferred<unknown>(), release = deferred<void>();
	let edit: Promise<void> | undefined;
	try {
		await session.create(settings);
		const initial = session.getSnapshot().project!;
		const layers = Array.from({ length: 48 }, (_, index) => createMotionLayer({
			id: `layer-${index}`, name: `Layer ${index}`, durationFrames: 60, content: { kind: 'null' },
		}));
		await session.edit([{ type: 'composition/replace', composition: { ...initial.compositions[0]!, layers } }]);
		await session.save();
		const before = session.getSnapshot().project!;
		const commands = createMotionscaperLayerCommands({
			project: before, compositionId: before.primaryCompositionId, edit: { type: 'rename', layerId: 'layer-23', name: 'Renamed layer' },
		});
		let applications = 0;
		const observed = new Proxy(commands, { getOwnPropertyDescriptor(target, key) {
			if (key === '0') applications++;
			return Reflect.getOwnPropertyDescriptor(target, key);
		} });
		const save = store.saveRecovery.bind(store);
		store.saveRecovery = async (value, ...rest) => {
			entered.resolve(value);
			await release.promise;
			return save(value, ...rest);
		};
		edit = session.edit(observed);
		const candidate = await entered.promise;
		assert.equal(session.getSnapshot().project, before);
		assert.equal(await store.loadRecovery(before.id), null);
		await assert.rejects(session.undo(), /operation is still running/iu);
		release.resolve(undefined);
		await edit;
		assert.equal(applications, 1);
		const after = session.getSnapshot().project!;
		assert.equal(after, candidate);
		assert.equal(after.revision, before.revision + 1);
		assert.equal(after.compositions[0]?.layers[23]?.name, 'Renamed layer');
		assert.deepEqual(await store.loadRecovery(before.id), after);
		await session.undo();
		assert.equal(session.getSnapshot().project?.compositions[0]?.layers[23]?.name, 'Layer 23');
		await session.redo();
		assert.equal(session.getSnapshot().project?.compositions[0]?.layers[23]?.name, 'Renamed layer');
	} finally {
		release.resolve(undefined);
		await edit?.catch(() => undefined);
		await session.dispose();
		await store.close();
	}
});

test('failed undo redo and settings retention preserve exact visible revision and complete history', async () => {
	const indexedDB = createInstrumentedIndexedDB(); const store = createMotionscaperProjectStore({ indexedDB: indexedDB as unknown as IDBFactory }); const session = new MotionscaperDocumentSession(store);
	try {
		await session.create(settings); await session.changeSettings({ ...settings, title: 'Edited' });
		const fail = async (operation: () => Promise<void>) => {
			const before = session.getSnapshot(); const observed: unknown[] = []; const unsubscribe = session.subscribe(() => observed.push(session.getSnapshot().project));
			const recovery = await store.loadRecovery(before.project!.id); indexedDB.failNextPutForStore('projects', new DOMException('Quota exhausted', 'QuotaExceededError'));
			await assert.rejects(operation(), /quota/iu); assert.deepEqual(session.getSnapshot(), before); assert.ok(observed.every((value) => value === before.project));
			assert.deepEqual(await store.loadRecovery(before.project!.id), recovery); unsubscribe();
		};
		await fail(() => session.undo()); await session.undo(); assert.equal(session.getSnapshot().project!.title, 'Original');
		await fail(() => session.redo()); await session.redo(); assert.equal(session.getSnapshot().project!.title, 'Edited');
		await fail(() => session.changeSettings({ ...settings, title: 'Rejected' })); await session.undo(); assert.equal(session.getSnapshot().project!.title, 'Original');
		await session.redo(); assert.equal(session.getSnapshot().project!.title, 'Edited');
	} finally { await store.close(); }
});

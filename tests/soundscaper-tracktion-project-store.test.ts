/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import {
	discardWorkingProject, publishTracktionProject, restoreTracktionProject, type TracktionVirtualFilesystem, type WorkingProject,
} from '../native/soundscaper-tracktion/wasm/tracktion-project-store.ts';
import { request, transact } from '../src/common/media/indexeddb.ts';
import { openTracktionProjectDatabase, tracktionProjectStores } from '../src/soundscaper/tracktion-web-project-library.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';

const [projects, generations] = tracktionProjectStores;
const id = 'a'.repeat(32);
const firstName = `${'1'.repeat(32)}.wav`;
const secondName = `${'2'.repeat(32)}.wav`;
const initialEdit = Uint8Array.of(4, 8, 16);
const initialMedia = Uint8Array.of(7, 14, 21, 28);
const addedMedia = Uint8Array.of(91, 92);
const draft = { id, directory: 'original', generation: 0, name: 'Working Edit', savedMedia: [] };

class ProjectFilesystem implements TracktionVirtualFilesystem {
	readonly files = new Map<string, Uint8Array>();
	readonly reads: string[] = [];
	readonly directories = new Set<string>();

	findObject(path: string) { return this.directories.has(path) ? { isFolder: true } : this.files.has(path) ? { isFolder: false } : null; }
	mkdirTree(path: string): void { this.directories.add(path); }
	readFile(path: string): Uint8Array {
		const bytes = this.files.get(path);
		assert.ok(bytes, `Missing fixture file ${path}`);
		this.reads.push(path);
		return bytes.slice();
	}
	writeFile(path: string, bytes: Uint8Array): void { this.files.set(path, bytes.slice()); }
	readdir(path: string): string[] {
		const prefix = `${path}/`;
		return [...this.files.keys()].filter((file) => file.startsWith(prefix)).map((file) => file.slice(prefix.length));
	}
	unlink(path: string): number { return this.files.delete(path) ? 0 : -1; }
	rmdir(path: string): void { this.directories.delete(path); }
}

class ProjectTree extends ProjectFilesystem {
	readonly inspected: string[] = [];

	override findObject(path: string) {
		this.inspected.push(path);
		return super.findObject(path);
	}

	override readdir(path: string): string[] {
		const prefix = `${path}/`;
		return ['.', '..', ...[...this.files.keys(), ...this.directories]
			.filter((child) => child.startsWith(prefix) && !child.slice(prefix.length).includes('/'))
			.map((child) => child.slice(prefix.length))];
	}
}

test('closing a browser Tracktion project removes its media without inspecting every file', () => {
	const fs = new ProjectTree();
	const project = '/projects/original';
	const media = `${project}/media`;
	const derived = `${media}/derived`;
	for (const path of [project, media, derived]) fs.mkdirTree(path);
	fs.writeFile(`${project}/project.tracktionedit`, initialEdit);
	for (let index = 0; index < 64; index += 1) fs.writeFile(`${media}/${index}.wav`, initialMedia);
	fs.writeFile(`${derived}/proxy.wav`, initialMedia);
	fs.writeFile('/clipboard/copied.wav', addedMedia);

	discardWorkingProject(fs, draft);

	assert.deepEqual(fs.inspected, [project, media, derived]);
	assert.deepEqual([...fs.files], [['/clipboard/copied.wav', addedMedia]]);
	assert.equal(fs.directories.size, 0);
});

test('closing a browser Tracktion project propagates a genuine file removal failure', (context) => {
	const fs = new ProjectTree();
	const project = '/projects/original';
	const file = `${project}/project.tracktionedit`;
	fs.mkdirTree(project);
	fs.writeFile(file, initialEdit);
	context.mock.method(fs, 'unlink', () => -1);
	assert.throws(() => discardWorkingProject(fs, draft), /project file could not be removed/u);
	assert.deepEqual(fs.files.get(file), initialEdit);
	assert.equal(fs.directories.has(project), true);
});

async function setup(context: TestContext) {
	const storage = createInstrumentedIndexedDB();
	const original = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
	Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: storage });
	context.after(() => {
		if (original) Object.defineProperty(globalThis, 'indexedDB', original);
		else Reflect.deleteProperty(globalThis, 'indexedDB');
	});
	const db = await openTracktionProjectDatabase();
	const name = db.name;
	db.close();
	const fs = new ProjectFilesystem();
	fs.writeFile('/projects/original/project.tracktionedit', initialEdit);
	fs.writeFile(`/projects/original/media/${firstName}`, initialMedia);
	return { storage, name, fs };
}

function publishFixtureEdit(fs: ProjectFilesystem, project: WorkingProject): Promise<WorkingProject> {
	return publishTracktionProject(fs, project, fs.readdir(`/projects/${project.directory}/media`));
}

async function clearSavedProjects(): Promise<void> {
	const db = await openTracktionProjectDatabase();
	try {
		await transact(db, tracktionProjectStores, 'readwrite', async (stores) => {
			await Promise.all(tracktionProjectStores.map(async (store) => await request(stores[store].clear())));
		});
	} finally {
		db.close();
	}
}

test('saving an edited Tracktion project reuses saved audio and updates only changed media', async (context) => {
	const { fs, storage, name } = await setup(context);
	const first = await publishFixtureEdit(fs, draft);
	assert.equal(first.generation, 1);
	fs.reads.length = 0;
	const revisedEdit = Uint8Array.of(32, 64);
	fs.writeFile('/projects/original/project.tracktionedit', revisedEdit);
	const revised = await publishFixtureEdit(fs, first);
	assert.deepEqual(fs.reads, ['/projects/original/project.tracktionedit']);
	assert.equal(storage.recordCount(name, projects), 2, 'one Edit manifest and one WAV record');

	fs.unlink(`/projects/original/media/${firstName}`);
	fs.writeFile(`/projects/original/media/${secondName}`, addedMedia);
	const edited = await publishFixtureEdit(fs, revised);
	assert.equal(edited.generation, 3);
	assert.equal(storage.recordCount(name, projects), 2, 'replacing a WAV removes its old record');
	const reopened = new ProjectFilesystem();
	await restoreTracktionProject(reopened, { ...draft, directory: 'reopened' });
	assert.deepEqual(reopened.files.get(`/projects/reopened/media/${secondName}`), addedMedia);
	assert.deepEqual(reopened.files.get('/projects/reopened/project.tracktionedit'), revisedEdit);
	assert.equal(reopened.files.has(`/projects/reopened/media/${firstName}`), false);
});

test('saving removes unused published WAVs atomically while preserving live Undo media', async (context) => {
	const { fs, storage, name } = await setup(context);
	const secondPath = `/projects/original/media/${secondName}`;
	fs.writeFile(secondPath, addedMedia);
	const first = await publishTracktionProject(fs, draft, [firstName, secondName]);
	assert.equal(storage.recordCount(name, projects), 3);
	const published = storage.records(name, projects);
	const generationsBefore = storage.records(name, generations);
	const rejected = new DOMException('The project manifest could not be published', 'QuotaExceededError');
	storage.failNextPutForStore(projects, rejected);
	await assert.rejects(publishTracktionProject(fs, first, [firstName]), (error) => error === rejected);
	assert.deepEqual(storage.records(name, projects), published);
	assert.deepEqual(storage.records(name, generations), generationsBefore);

	fs.reads.length = 0;
	const pruned = await publishTracktionProject(fs, first, [firstName]);
	assert.equal(pruned.id, id);
	assert.equal(pruned.generation, first.generation + 1);
	assert.deepEqual(pruned.savedMedia, [firstName]);
	assert.equal(storage.recordCount(name, projects), 2);
	assert.deepEqual(fs.reads, ['/projects/original/project.tracktionedit']);
	assert.deepEqual(fs.files.get(secondPath), addedMedia);
	const reopened = new ProjectFilesystem();
	await restoreTracktionProject(reopened, { ...draft, directory: 'reopened' });
	assert.equal(reopened.files.has(`/projects/reopened/media/${secondName}`), false);

	const redone = await publishTracktionProject(fs, pruned, [firstName, secondName]);
	assert.equal(redone.id, id);
	assert.equal(redone.generation, pruned.generation + 1);
	assert.deepEqual(storage.records(name, projects), [
		{ edit: initialEdit, mediaNames: [firstName, secondName] }, initialMedia, addedMedia,
	]);
});

test('saving new Tracktion audio queues bounded groups and rolls back a failed media write', async (context) => {
	const { fs, storage, name } = await setup(context);
	const previous = await publishFixtureEdit(fs, draft);
	const previousRecords = storage.records(name, projects);
	const previousGeneration = storage.records(name, generations);
	const media = Array.from({ length: 19 }, (_, offset) => ({
		name: `${(offset + 2).toString(16).padStart(32, '0')}.wav`, bytes: Uint8Array.of(offset + 1),
	}));
	const edit = Uint8Array.of(3, 6, 9);
	fs.writeFile('/projects/original/project.tracktionedit', edit);
	fs.unlink(`/projects/original/media/${firstName}`);
	for (const file of media) fs.writeFile(`/projects/original/media/${file.name}`, file.bytes);

	const failure = new DOMException('The browser has no more space for this WAV', 'QuotaExceededError');
	let failMedia = true;
	let submitted = 0;
	let outstanding = 0;
	let peakOutstanding = 0;
	let removedObsolete = false;
	const db = await openTracktionProjectDatabase();
	const begin = db.transaction.bind(db);
	context.mock.method(db, 'transaction', (stores: string | string[], mode: IDBTransactionMode) => {
		const transaction = begin(stores, mode);
		const objectStore = transaction.objectStore.bind(transaction);
		context.mock.method(transaction, 'objectStore', (storeName: string) => {
			const store = objectStore(storeName);
			if (storeName !== projects) return store;
			const remove = store.delete.bind(store);
			context.mock.method(store, 'delete', (key: IDBValidKey | IDBKeyRange) => {
				if (key === `${id}/${firstName}`) removedObsolete = true;
				return remove(key);
			});
			const put = store.put.bind(store);
			context.mock.method(store, 'put', (value: unknown, key?: IDBValidKey) => {
				if (!String(key).startsWith(`${id}/`)) return put(value, key);
				assert.equal(removedObsolete, true, 'the transaction drops obsolete media before writing replacements');
				if (++submitted === 9 && failMedia) storage.failNextPutForStore(projects, failure);
				peakOutstanding = Math.max(peakOutstanding, ++outstanding);
				const pending = put(value, key);
				queueMicrotask(() => { outstanding -= 1; });
				return pending;
			});
			return store;
		});
		return transaction;
	});
	try {
		await assert.rejects(publishFixtureEdit(fs, previous), (error) => error === failure);
		assert.deepEqual(storage.records(name, projects), previousRecords);
		assert.deepEqual(storage.records(name, generations), previousGeneration);
		failMedia = false;
		submitted = 0;
		peakOutstanding = 0;
		removedObsolete = false;
		const published = await publishFixtureEdit(fs, previous);
		assert.equal(published.generation, previous.generation + 1);
		assert.equal(submitted, media.length);
		assert.ok(peakOutstanding > 1, 'independent media writes are queued together');
		assert.ok(peakOutstanding <= 8, 'the media write window is bounded');
		assert.equal(storage.recordCount(name, projects), media.length + 1);
		const reopened = new ProjectFilesystem();
		await restoreTracktionProject(reopened, { ...draft, directory: 'reopened' });
		assert.deepEqual(reopened.files.get('/projects/reopened/project.tracktionedit'), edit);
		assert.equal(reopened.files.has(`/projects/reopened/media/${firstName}`), false);
		for (const file of media) assert.deepEqual(reopened.files.get(`/projects/reopened/media/${file.name}`), file.bytes);
	} finally {
		db.close();
	}
});

test('reopening saved Tracktion audio reads bounded groups before writing the Edit', async (context) => {
	const { storage, name } = await setup(context);
	const media = Array.from({ length: 19 }, (_, offset) => ({
		name: `${(offset + 1).toString(16).padStart(32, '0')}.wav`, bytes: Uint8Array.of(offset + 1),
	}));
	storage.seedRecord(name, projects, { edit: initialEdit, mediaNames: media.map((file) => file.name) }, id);
	storage.seedRecord(name, generations, 3, id);
	for (const file of media) {
		if (file !== media.at(-1)) storage.seedRecord(name, projects, file.bytes, `${id}/${file.name}`);
	}
	const path = '/projects/reopened';
	const edit = `${path}/project.tracktionedit`;
	const incomplete = new ProjectFilesystem();
	await assert.rejects(restoreTracktionProject(incomplete, { ...draft, directory: 'reopened' }), /media is unavailable/u);
	assert.equal(incomplete.files.has(edit), false);
	const last = media.at(-1);
	assert.ok(last);
	storage.seedRecord(name, projects, last.bytes, `${id}/${last.name}`);
	storage.stats.getRequests.length = 0;
	const windows: number[] = [];
	class ObservedFilesystem extends ProjectFilesystem {
		override writeFile(target: string, data: Uint8Array): void {
			if (target.startsWith(`${path}/media/`)) {
				const completed = storage.stats.getRequests.filter(({ key }) => String(key).startsWith(`${id}/`)).length;
				windows.push(completed - windows.length);
			}
			super.writeFile(target, data);
		}
	}
	const reopened = new ObservedFilesystem();
	const restored = await restoreTracktionProject(reopened, { ...draft, directory: 'reopened' });
	assert.equal(restored.generation, 3);
	assert.equal(windows.length, media.length);
	assert.ok(Math.max(...windows) > 1, 'independent media requests are queued together');
	assert.ok(Math.max(...windows) <= 8, 'the media request window is bounded');
	assert.deepEqual(reopened.files.get(edit), initialEdit);
	for (const file of media) assert.deepEqual(reopened.files.get(`${path}/media/${file.name}`), file.bytes);
});

test('legacy inline Tracktion audio reopens and is moved into its own record on the next save', async (context) => {
	const { storage, name } = await setup(context);
	storage.seedRecord(name, projects, { edit: initialEdit, media: [{ name: firstName, bytes: initialMedia }] }, id);
	storage.seedRecord(name, generations, 7, id);
	const reopened = new ProjectFilesystem();
	const restored = await restoreTracktionProject(reopened, { ...draft, directory: 'legacy' });
	assert.equal(restored.generation, 7);
	assert.equal(restored.name, 'Untitled project');
	assert.deepEqual(reopened.files.get(`/projects/legacy/media/${firstName}`), initialMedia);
	const otherFilesystem = new ProjectFilesystem();
	const other = await restoreTracktionProject(otherFilesystem, { ...draft, directory: 'other-legacy' });
	const migrated = await publishFixtureEdit(reopened, restored);
	assert.equal(migrated.generation, 7);
	assert.deepEqual(storage.records(name, generations), [7]);
	assert.deepEqual(storage.records(name, projects), [
		{ edit: initialEdit, mediaNames: [firstName] }, initialMedia,
	]);
	const saved = new ProjectFilesystem();
	await restoreTracktionProject(saved, { ...draft, directory: 'migrated' });
	assert.deepEqual(saved.files.get(`/projects/migrated/media/${firstName}`), initialMedia);

	otherFilesystem.unlink(`/projects/other-legacy/media/${firstName}`);
	otherFilesystem.writeFile(`/projects/other-legacy/media/${secondName}`, addedMedia);
	const otherEdit = Uint8Array.of(2, 4, 8);
	otherFilesystem.writeFile('/projects/other-legacy/project.tracktionedit', otherEdit);
	const changed = await publishFixtureEdit(otherFilesystem, other);
	assert.equal(changed.generation, 8);
	assert.deepEqual(storage.records(name, projects), [
		{ edit: otherEdit, mediaNames: [secondName] }, addedMedia,
	]);
	await assert.rejects(publishFixtureEdit(reopened, migrated), /Another browser tab saved/u);
});

test('a failed or stale Tracktion save keeps the previous Edit and all its audio', async (context) => {
	const { fs, storage, name } = await setup(context);
	const first = await publishFixtureEdit(fs, draft);
	const snapshot = storage.records(name, projects);
	fs.unlink(`/projects/original/media/${firstName}`);
	fs.writeFile(`/projects/original/media/${secondName}`, addedMedia);
	fs.reads.length = 0;
	await assert.rejects(publishFixtureEdit(fs, draft), /Another browser tab saved/u);
	assert.equal(fs.reads.some((path) => path.endsWith('.wav')), false);
	storage.failNextPutForStore(generations, new Error('The disk is unavailable'));
	await assert.rejects(publishFixtureEdit(fs, first), /The disk is unavailable/u);
	assert.deepEqual(storage.records(name, projects), snapshot);
	const restored = new ProjectFilesystem();
	await restoreTracktionProject(restored, { ...draft, directory: 'after-failure' });
	assert.deepEqual(restored.files.get(`/projects/after-failure/media/${firstName}`), initialMedia);
	assert.equal(restored.files.has(`/projects/after-failure/media/${secondName}`), false);
	const retried = await publishFixtureEdit(fs, first);
	assert.equal(retried.generation, 2);
});

test('an unchanged Tracktion save lets a second tab publish its real edit', async (context) => {
	const { fs, storage, name } = await setup(context);
	const encoder = new TextEncoder();
	const edit = (rootId: string, clipId: string) => encoder.encode(
		`<?xml version="1.0" encoding="UTF-8"?>\r\n\r\n<EDIT name="Piano 🎹" projectID="${rootId}"><CLIP projectID="${clipId}"/></EDIT>`,
	);
	fs.writeFile('/projects/original/project.tracktionedit', edit('0/f', '0/7'));
	const first = await publishFixtureEdit(fs, draft);
	const otherFilesystem = new ProjectFilesystem();
	const second = await restoreTracktionProject(otherFilesystem, { ...draft, directory: 'second' });
	const metadata = storage.records(name, generations);
	const savedEdit = storage.records(name, projects);
	fs.writeFile('/projects/original/project.tracktionedit', edit('0/102bad', '0/7'));
	assert.equal((await publishFixtureEdit(fs, first)).generation, first.generation);
	assert.deepEqual(storage.records(name, generations), metadata);
	assert.deepEqual(storage.records(name, projects), savedEdit);
	assert.equal((await publishFixtureEdit(otherFilesystem, second)).generation, second.generation);

	const revisedEdit = edit('0/102bad', '0/8');
	otherFilesystem.writeFile('/projects/second/project.tracktionedit', revisedEdit);
	otherFilesystem.writeFile(`/projects/second/media/${secondName}`, addedMedia);
	const updated = await publishFixtureEdit(otherFilesystem, second);
	assert.equal(updated.generation, first.generation + 1);
	assert.deepEqual(updated.savedMedia, [firstName, secondName]);
	await assert.rejects(publishFixtureEdit(fs, first), /Another browser tab saved/u);
	const reopened = new ProjectFilesystem();
	await restoreTracktionProject(reopened, { ...draft, directory: 'reopened' });
	assert.deepEqual(reopened.files.get('/projects/reopened/project.tracktionedit'), revisedEdit);
	assert.deepEqual(reopened.files.get(`/projects/reopened/media/${secondName}`), addedMedia);
});

for (const changed of [false, true]) test(`Save reconstructs a missing browser library from the open Edit (changed: ${changed})`, async (context) => {
	const { fs, storage, name } = await setup(context);
	const first = await publishFixtureEdit(fs, draft);
	await clearSavedProjects();
	const edited = Uint8Array.of(16, 32, 64);
	if (changed) {
		fs.writeFile('/projects/original/project.tracktionedit', edited);
		fs.writeFile(`/projects/original/media/${secondName}`, addedMedia);
	}
	const failure = new Error('The browser could not write its recovery metadata');
	storage.failNextPutForStore(generations, failure);
	await assert.rejects(publishFixtureEdit(fs, first), (error) => error === failure);
	assert.deepEqual(storage.records(name, projects), []);
	assert.deepEqual(storage.records(name, generations), []);

	const recovered = await publishFixtureEdit(fs, first);
	assert.notEqual(recovered.id, first.id);
	assert.match(recovered.id, /^[0-9a-f]{32}$/u);
	assert.equal(recovered.directory, first.directory);
	assert.equal(recovered.generation, 1);
	assert.equal(recovered.name, first.name);
	assert.deepEqual(recovered.savedMedia, changed ? [firstName, secondName] : [firstName]);
	assert.deepEqual(await publishFixtureEdit(fs, recovered), recovered);
	assert.equal(storage.recordCount(name, generations), 1);
	const reopened = new ProjectFilesystem();
	await restoreTracktionProject(reopened, { ...draft, id: recovered.id, directory: 'reopened' });
	assert.deepEqual(reopened.files.get('/projects/reopened/project.tracktionedit'), changed ? edited : initialEdit);
	assert.deepEqual(reopened.files.get(`/projects/reopened/media/${firstName}`), initialMedia);
	assert.deepEqual(reopened.files.get(`/projects/reopened/media/${secondName}`), changed ? addedMedia : undefined);
});

test('a concurrent publication wins if it restores the original identity before the recovery write', async (context) => {
	const { fs, storage, name } = await setup(context);
	const first = await publishFixtureEdit(fs, draft);
	await clearSavedProjects();
	const db = await openTracktionProjectDatabase();
	const begin = db.transaction.bind(db);
	const newer = { generation: first.generation + 1, name: first.name, updated: 123 };
	const updatedSnapshot = { edit: Uint8Array.of(1, 2, 3), mediaNames: [] };
	const observation = context.mock.method(db, 'transaction', (stores: string | string[], mode: IDBTransactionMode) => {
		if (mode === 'readwrite') {
			storage.seedRecord(name, generations, newer, first.id);
			storage.seedRecord(name, projects, updatedSnapshot, first.id);
		}
		return begin(stores, mode);
	});
	try {
		await assert.rejects(publishFixtureEdit(fs, first), /Another browser tab saved/u);
		assert.equal(observation.mock.callCount(), 2);
		assert.deepEqual(storage.records(name, generations), [newer]);
		assert.deepEqual(storage.records(name, projects), [updatedSnapshot]);
	} finally {
		db.close();
	}
});

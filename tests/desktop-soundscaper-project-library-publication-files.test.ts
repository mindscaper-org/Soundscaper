/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, renameSync, writeFileSync } from 'node:fs';
import filesystem from 'node:fs/promises';
import { link, mkdir, mkdtemp, open, readFile, rename, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { SoundscaperDesktopProjectLibraryCatalog } from '../desktop/soundscaper-project-library-catalog.ts';
import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { initializeSoundscaperDesktopProjectLibraryDatabase } from '../desktop/soundscaper-project-library-database.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { createSoundscaperDesktopLibraryFreezeMediaBinding, freezeRelativeFileForSoundscaperDesktopLibraryBinding } from '../desktop/soundscaper-project-library-media-binding.ts';
import type {
	SoundscaperDesktopProjectLibraryPublicationCheckpoint,
	SoundscaperDesktopProjectLibraryPublicationPlan,
} from '../desktop/soundscaper-project-library-publication-contract.ts';
import { SoundscaperDesktopProjectLibraryPublicationHost } from '../desktop/soundscaper-project-library-publication-host.ts';
import {
	readSoundscaperDesktopProjectLibraryFile,
	retrySoundscaperProjectReadOpen,
} from '../desktop/soundscaper-project-library-immutable-files.ts';
import {
	materializeSoundscaperDesktopProjectLibraryPublication,
	stageSoundscaperDesktopProjectLibraryPublication,
} from '../desktop/soundscaper-project-library-publication-files.ts';
import { createSoundscaperDesktopProjectLibraryTransferBodies } from '../desktop/soundscaper-project-library-transfer-contract.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

test('Windows project reads retry descriptor exhaustion within a fixed bound', async () => {
	const error = Object.assign(new Error('too many open files'), { code: 'EMFILE' });
	let attempts = 0;
	const probe = async () => { attempts += 1; if (attempts === 1) throw error; return 'opened'; };
	assert.equal(await retrySoundscaperProjectReadOpen(probe, 'win32'), 'opened');
	assert.equal(attempts, 2);
	attempts = 0;
	await assert.rejects(retrySoundscaperProjectReadOpen(probe, 'linux'), error);
	assert.equal(attempts, 1);
	attempts = 0;
	await assert.rejects(retrySoundscaperProjectReadOpen(async () => { attempts += 1; throw error; }, 'win32'), error);
	assert.equal(attempts, 4);
});

test('cancelling Windows project read backoff stops further attempts to open the file', async () => {
	const controller = new AbortController();
	let attempts = 0;
	const reading = retrySoundscaperProjectReadOpen(async () => {
		attempts += 1;
		controller.abort();
		throw Object.assign(new Error('too many open files'), { code: 'EMFILE' });
	}, 'win32', controller.signal);
	await assert.rejects(reading, { name: 'AbortError' });
	assert.equal(attempts, 1);
});

test('a project-library body can be reopened through filesystem reads shorter than requested', async (context) => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-library-partial-read-'));
	context.after(() => rm(root, { recursive: true, force: true }));
	const path = join(root, 'project.json');
	const bytes = new TextEncoder().encode('{"title":"Recorded session"}');
	await writeFile(path, bytes);
	const handle = await open(path, 'r');
	const prototype = Object.getPrototypeOf(handle) as {
		read(buffer: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesRead: number }>;
	};
	const read = prototype.read;
	await handle.close();
	const readTargets = new Set<Uint8Array>();
	context.mock.method(prototype, 'read', function (this: FileHandle,
		buffer: Uint8Array, offset: number, length: number, position: number,
	) {
		readTargets.add(buffer);
		return read.call(this, buffer, offset, Math.min(7, length), position);
	});

	const reopened = await readSoundscaperDesktopProjectLibraryFile(root, 'project.json', bytes.length, digest(bytes));
	assert.deepEqual(reopened, bytes);
	assert.equal(readTargets.size, 1);
	assert.equal(readTargets.has(reopened), true, 'read directly into the authenticated output buffer');
});

test('a rename publication reuses PCM and copies only its metadata when hard links are unsupported', async (context) => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-no-hardlink-rename-'));
	const database = new DatabaseSync(':memory:');
	context.after(async () => { database.close(); await rm(root, { recursive: true, force: true }); });
	initializeSoundscaperDesktopProjectLibraryDatabase(database);
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const catalog = SoundscaperDesktopProjectLibraryCatalog.create({
		database,
		owner: { product: 'soundscaper', processId: 932, instanceId: 'no-hardlink-publisher' },
		randomId: () => 'f'.repeat(48),
	});
	catalog.acceptHandshake(handshake);
	const lease = catalog.acquireLease({ ttlMs: 30_000 });
	let secondPublication = false;
	let noPcmStage = false;
	let id = 0;
	const host = SoundscaperDesktopProjectLibraryPublicationHost.create({
		database, appDataPath: root,
		randomId: () => (++id).toString(16).padStart(48, '0'),
		checkpoint: (phase: string) => {
			if (secondPublication && phase === 'prepared') {
				noPcmStage = !readdirSync(join(host.paths.libraryRoot, 'stage'))
					.some((name) => name.endsWith('-0001.stage'));
			}
		},
	});
	host.acceptHandshake(handshake);
	const bodyBytes = Uint8Array.from({ length: 36 }, (_value, index) => index);
	const project = frozenProject(digest(bodyBytes));
	const body = createSoundscaperDesktopProjectLibraryTransferBodies(project,
		digest(new TextEncoder().encode(JSON.stringify(project))))[0]!;
	const mediaPath = join(host.paths.managedMediaRoot,
		createSoundscaperDesktopLibraryFreezeMediaBinding(
			body.sourceId, body.storageKey, body.byteLength, body.sha256).relativeFile);
	const first = await host.publish({
		lease, expectedMetadataRevision: 0, expectedProject: null, project,
		bodies: [{ descriptor: body, chunks: { async *[Symbol.asyncIterator]() { yield bodyBytes; } } }],
	});
	assert.deepEqual([...await readFile(mediaPath)], [...bodyBytes]);
	const links: Array<readonly [string, string]> = [];
	const unavailableLink: typeof link = async (source, destination): Promise<void> => {
		links.push([String(source), String(destination)]);
		throw Object.assign(new Error('hard links unavailable'), { code: 'EOPNOTSUPP' });
	};
	const renamed = applySoundscaperProjectCommand(project, { type: 'project/rename', title: 'Renamed project' });
	const renamedBody = createSoundscaperDesktopProjectLibraryTransferBodies(renamed,
		digest(new TextEncoder().encode(JSON.stringify(renamed))))[0]!;
	secondPublication = true;
	const second = await host.publish({
		lease, expectedMetadataRevision: first.metadataRevision,
		expectedProject: { projectRevision: first.project.projectRevision, projectSha256: first.project.sha256 },
		project: renamed,
		bodies: [{ descriptor: renamedBody,
			chunks: { [Symbol.asyncIterator]() { throw new Error('Reused PCM was streamed'); } } }],
	}, undefined, undefined, new Set([0]), { linkFile: unavailableLink });
	assert.equal(second.project.name, 'Renamed project');
	assert.equal(noPcmStage, true);
	assert.deepEqual([...await readFile(mediaPath)], [...bodyBytes]);
	assert.equal(links.length, 2);
	assert.match(links[0]![0], /media[/\\]freeze/u);
	assert.match(links[1]![1], /projects[/\\]/u);
});

test('reused-body staging does not swallow collisions, missing files, I/O errors, or content corruption', async (context) => {
	for (const code of ['EEXIST', 'ENOENT', 'EIO']) {
		const fixture = await publicationFixture(context);
		const refusedLink = async (): Promise<void> => {
			throw Object.assign(new Error(`link failed: ${code}`), { code });
		};
		await assert.rejects(stageSoundscaperDesktopProjectLibraryPublication(
			fixture.paths, fixture.transactionId, fixture.plan, undefined, new Set([0]), refusedLink),
			(error: unknown) => error instanceof Error && error.message === `link failed: ${code}`);
	}
	const fixture = await publicationFixture(context);
	await writeFile(fixture.mediaPath, new Uint8Array(fixture.bodyBytes.byteLength));
	await assert.rejects(stageSoundscaperDesktopProjectLibraryPublication(
		fixture.paths, fixture.transactionId, fixture.plan, undefined, new Set([0]),
		async () => { throw new Error('A corrupted body reached the link step'); }), /SHA-256/iu);
});

test('unsupported staging links reuse authenticated bytes only while the original file is unchanged', async (context) => {
	const unchanged = await publicationFixture(context);
	const replaced = await publicationFixture(context);
	const probe = await open(unchanged.mediaPath, 'r');
	const prototype = Object.getPrototypeOf(probe) as {
		read(buffer: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesRead: number }>;
	};
	const read = prototype.read;
	await probe.close();
	let bodyReads = 0;
	context.mock.method(prototype, 'read', function (this: FileHandle,
		buffer: Uint8Array, offset: number, length: number, position: number,
	) {
		if (length === unchanged.bodyBytes.byteLength) bodyReads++;
		return read.call(this, buffer, offset, length, position);
	});
	const unavailable = Object.assign(new Error('hard links unavailable'), { code: 'EOPNOTSUPP' });

	await stageSoundscaperDesktopProjectLibraryPublication(
		unchanged.paths, unchanged.transactionId, unchanged.plan, undefined, new Set([0]),
		() => Promise.reject(unavailable),
	);
	assert.equal(bodyReads, 1);
	await assert.rejects(stageSoundscaperDesktopProjectLibraryPublication(
		replaced.paths, replaced.transactionId, replaced.plan, undefined, new Set([0]),
		async () => {
			await rename(replaced.mediaPath, `${replaced.mediaPath}.previous`);
			await writeFile(replaced.mediaPath, new Uint8Array(replaced.bodyBytes.byteLength));
			throw unavailable;
		},
	), /SHA-256 snapshot verification/u);
});

test('a refused publication preserves every stage it did not create', async (context) => {
	for (const { index, reused } of [
		{ index: 0, reused: new Set<number>() },
		{ index: 1, reused: new Set<number>() },
		{ index: 1, reused: new Set([0]) },
	]) {
		const fixture = await publicationFixture(context);
		const existingName = `${fixture.transactionId}-${String(index).padStart(4, '0')}.stage`;
		const directory = join(fixture.paths.libraryRoot, 'stage');
		const path = join(directory, existingName);
		const existing = new Uint8Array([5, 6, 7]);
		await mkdir(directory, { recursive: true });
		await writeFile(path, existing);

		await assert.rejects(stageSoundscaperDesktopProjectLibraryPublication(
			fixture.paths, fixture.transactionId, fixture.plan, undefined, reused,
		), { code: 'EEXIST' });
		assert.deepEqual(new Uint8Array(await readFile(path)), existing);
		assert.deepEqual(readdirSync(directory), [existingName]);
	}
});

test('publication staging reports its original failure when retiring an owned stage also fails', async (context) => {
	const fixture = await publicationFixture(context);
	const original = Object.assign(new Error('Cannot link the reused PCM'), { code: 'EIO' });
	const cleanup = Object.assign(new Error('Cannot retire the owned project stage'), { code: 'EACCES' });
	const projectStage = join(fixture.paths.libraryRoot, 'stage', `${fixture.transactionId}-0000.stage`);
	const unlink = filesystem.unlink;
	const refusingUnlink = context.mock.method(filesystem, 'unlink', (path: Parameters<typeof unlink>[0]) => (
		path === projectStage ? Promise.reject(cleanup) : unlink(path)
	));
	syncBuiltinESMExports();
	try {
		await assert.rejects(stageSoundscaperDesktopProjectLibraryPublication(
			fixture.paths, fixture.transactionId, fixture.plan, undefined, new Set([0]),
			() => Promise.reject(original),
		), (error: unknown) => {
			assert.ok(error instanceof AggregateError);
			assert.deepEqual(error.errors, [original, cleanup]);
			assert.equal(error.cause, cleanup);
			return true;
		});
	} finally {
		refusingUnlink.mock.restore();
		syncBuiltinESMExports();
	}
});

test('materialization and crash recovery synchronize a copy before removing its stage', async (context) => {
	const fixture = await publicationFixture(context);
	const unavailable = Object.assign(new Error('hard links unavailable'), { code: 'EOPNOTSUPP' });
	const refuseLink = () => Promise.reject(unavailable);
	const [stage] = await stageSoundscaperDesktopProjectLibraryPublication(
		fixture.paths, fixture.transactionId, fixture.plan, undefined, new Set([0]), refuseLink,
	);
	assert.ok(stage);
	const root = fixture.paths.libraryRoot;
	const staged = join(root, stage.stageRelativeFile);
	const published = join(root, stage.finalRelativeFile);
	const probe = await open(staged, 'r');
	const prototype = Object.getPrototypeOf(probe) as { sync(): Promise<void> };
	const sync = prototype.sync;
	await probe.close();
	const storageFailure = Object.assign(new Error('copy flush failed'), { code: 'EIO' });
	let attempts = 0;
	context.mock.method(prototype, 'sync', async function (this: FileHandle) {
		assert.equal((await this.stat()).ino, (await filesystem.stat(published)).ino);
		assert.equal(await readFile(staged, 'utf8'), fixture.document);
		if (++attempts === 1) throw storageFailure;
		await sync.call(this);
	});

	await assert.rejects(materializeSoundscaperDesktopProjectLibraryPublication(root, [stage], { linkFile: refuseLink }), storageFailure);
	assert.equal(await readFile(staged, 'utf8'), fixture.document);
	await materializeSoundscaperDesktopProjectLibraryPublication(root, [stage], { linkFile: refuseLink });
	assert.equal(attempts, 2);
	assert.equal(await readFile(published, 'utf8'), fixture.document);
	await assert.rejects(readFile(staged), { code: 'ENOENT' });
});

for (const identical of [true, false]) {
	test(`copy fallback authenticates a concurrently installed ${identical ? 'identical' : 'different'} file`, async (context) => {
		const fixture = await publicationFixture(context);
		const [stage] = await stageSoundscaperDesktopProjectLibraryPublication(
			fixture.paths, fixture.transactionId, fixture.plan, undefined, new Set([0]),
		);
		assert.ok(stage);
		const root = fixture.paths.libraryRoot;
		const staged = join(root, stage.stageRelativeFile);
		const published = join(root, stage.finalRelativeFile);
		const installed = identical ? fixture.document : '0'.repeat(fixture.document.length);
		const materialize = materializeSoundscaperDesktopProjectLibraryPublication(root, [stage], {
			linkFile: async () => {
				await writeFile(published, installed, { flag: 'wx' });
				throw Object.assign(new Error('hard links unavailable'), { code: 'EOPNOTSUPP' });
			},
		});
		if (identical) {
			await materialize;
			await assert.rejects(readFile(staged), { code: 'ENOENT' });
		} else {
			await assert.rejects(materialize, /SHA-256 snapshot verification/u);
			assert.equal(await readFile(staged, 'utf8'), fixture.document);
		}
		assert.equal(await readFile(published, 'utf8'), installed);
	});
}

for (const mode of ['publish', 'recover', 'copy'] as const) {
	test(`${mode} authenticates unchanged PCM once across library publication phases`, async (context) => {
		const interrupted = new Error('test interruption after journal preparation');
		let interrupt = mode === 'recover';
		const { database, host, request, body, bodyPath, pcm, atCheckpoint } = await pcmPublication(context);
		atCheckpoint((phase) => {
			if (interrupt && phase === 'prepared') throw interrupted;
		});
		const readProbe = await open(import.meta.filename, 'r');
		const prototype = Object.getPrototypeOf(readProbe) as {
			read(buffer: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesRead: number }>;
		};
		const read = prototype.read;
		await readProbe.close();
		let bodyReads = 0;
		context.mock.method(prototype, 'read', function (
			this: FileHandle, buffer: Uint8Array, offset: number, length: number, position: number,
		) {
			if (length === body.byteLength) bodyReads++;
			return read.call(this, buffer, offset, length, position);
		});
		if (mode === 'recover') {
			await assert.rejects(host.publish(request), interrupted);
			interrupt = false;
			await host.recover({ lease: request.lease });
		} else {
			const missingLinks = mode === 'copy' ? () => Promise.reject(
				Object.assign(new Error('hard links unavailable'), { code: 'EOPNOTSUPP' }),
			) : undefined;
			await host.publish(request, undefined, undefined, undefined, { linkFile: missingLinks });
		}

		assert.equal(bodyReads, 1);
		assert.deepEqual(new Uint8Array(await readFile(bodyPath)), pcm);
		assert.deepEqual(readdirSync(join(host.paths.libraryRoot, 'stage')), []);
		assert.equal(database.prepare("SELECT state FROM publication_journal").get()?.state, 'complete');
	});
}

test('raw PCM streams detach caller-owned bytes before the asynchronous stage write', async context => {
	const { host, request, bodyPath, pcm } = await pcmPublication(context);
	const expected = pcm.slice();
	const probe = await open(new URL(import.meta.url), 'r');
	const prototype = Object.getPrototypeOf(probe) as {
		write(buffer: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesWritten: number }>;
	};
	const write = prototype.write;
	await probe.close();
	let bodyWrites = 0;
	context.mock.method(prototype, 'write', function (this: FileHandle,
		buffer: Uint8Array, offset: number, length: number, position: number,
	) {
		if (buffer.byteLength === expected.byteLength) {
			bodyWrites += 1;
			pcm.fill(0xff);
		}
		return write.call(this, buffer, offset, length, position);
	});
	await host.publish(request);
	assert.ok(bodyWrites > 0);
	assert.notDeepEqual(pcm, expected);
	assert.deepEqual(new Uint8Array(await readFile(bodyPath)), expected);
});

test('a raw PCM stream cannot forge an admitted chunk with a matching length', async context => {
	const { host, request, pcm } = await pcmPublication(context);
	const forged = Object.freeze({ byteLength: pcm.byteLength });
	const [body] = request.bodies;
	assert.ok(body);
	await assert.rejects(host.publish({ ...request, bodies: [{ ...body,
		chunks: { async *[Symbol.asyncIterator]() { yield forged; } },
	}] }), /publication chunk is invalid/u);
});

test('publication settlement still authenticates PCM replaced after commit', async (context) => {
	const { database, host, request, bodyPath, pcm, atCheckpoint } = await pcmPublication(context);
	atCheckpoint((phase) => {
		if (phase !== 'committed') return;
		renameSync(bodyPath, `${bodyPath}.previous`);
		writeFileSync(bodyPath, new Uint8Array(pcm.length));
	});

	await assert.rejects(host.publish(request), /SHA-256 snapshot verification/u);
	assert.equal(database.prepare("SELECT state FROM publication_journal").get()?.state, 'committed');
});

test('publication does not commit metadata for PCM that changed after materialization', async (context) => {
	const { database, host, request, bodyPath, pcm, atCheckpoint } = await pcmPublication(context);
	atCheckpoint((phase) => {
		if (phase !== 'materialized') return;
		renameSync(bodyPath, `${bodyPath}.previous`);
		writeFileSync(bodyPath, new Uint8Array(pcm.length));
	});

	await assert.rejects(host.publish(request), /SHA-256 snapshot verification/u);
	assert.equal(database.prepare("SELECT state FROM publication_journal").get()?.state, 'materialized');
	assert.equal(database.prepare("SELECT revision FROM library_metadata").get()?.revision, 0);
	assert.equal(database.prepare("SELECT COUNT(*) AS count FROM project_revisions").get()?.count, 0);
	await rm(bodyPath);
	const recovered = await host.recover({ lease: request.lease });
	assert.equal(recovered.outcome, 'committed');
	assert.deepEqual(new Uint8Array(await readFile(bodyPath)), pcm);
});

async function pcmPublication(context: test.TestContext) {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-verified-publication-'));
	const database = new DatabaseSync(':memory:');
	context.after(async () => { database.close(); await rm(root, { recursive: true, force: true }); });
	initializeSoundscaperDesktopProjectLibraryDatabase(database);
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const catalog = SoundscaperDesktopProjectLibraryCatalog.create({
		database,
		owner: { product: 'soundscaper', processId: 933, instanceId: 'verified-publisher' },
	});
	catalog.acceptHandshake(handshake);
	const lease = catalog.acquireLease({ ttlMs: 30_000 });
	let checkpoint: (phase: SoundscaperDesktopProjectLibraryPublicationCheckpoint) => void = () => undefined;
	const host = SoundscaperDesktopProjectLibraryPublicationHost.create({
		database, appDataPath: root, checkpoint: (phase: SoundscaperDesktopProjectLibraryPublicationCheckpoint) => checkpoint(phase),
	});
	host.acceptHandshake(handshake);
	const pcm = Uint8Array.from({ length: 36 }, (_, index) => index);
	const project = frozenProject(digest(pcm));
	const body = createSoundscaperDesktopProjectLibraryTransferBodies(project,
		digest(new TextEncoder().encode(JSON.stringify(project))))[0]!;
	const bodyPath = join(host.paths.managedMediaRoot,
		createSoundscaperDesktopLibraryFreezeMediaBinding(
			body.sourceId, body.storageKey, body.byteLength, body.sha256).relativeFile);
	return {
		database, host, body, bodyPath, pcm,
		atCheckpoint: (next: typeof checkpoint) => { checkpoint = next; },
		request: {
			lease, expectedMetadataRevision: 0, expectedProject: null, project,
			bodies: [{ descriptor: body, chunks: { async *[Symbol.asyncIterator]() { yield pcm; } } }],
		},
	};
}

test('native upload rejects a same-length PCM digest mismatch and accepts an exact retry', async context => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-freeze-digest-'));
	context.after(() => rm(root, { recursive: true, force: true }));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath: root, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-freeze-digest' },
		onLeaseLost: () => undefined, testControl: null,
	});
	try {
		const session = main.openSession(handshake);
		const bytes = Uint8Array.from({ length: 36 }, (_value, index) => index);
		const project = frozenProject(digest(bytes));
		const bodies = createSoundscaperDesktopProjectLibraryTransferBodies(project, digest(new TextEncoder().encode(JSON.stringify(project))));
		const request = { expectedMetadataRevision: 0, expectedProject: null, project, bodies };
		const firstId = 'c'.repeat(48);
		await session.beginPublication({ ...request, publicationId: firstId });
		const changed = bytes.slice();
		changed[0] = 0xff;
		assert.equal((await session.writePublicationChunk({ publicationId: firstId, bodyIndex: 0, offset: 0, bytes: changed })).complete, true);
		await assert.rejects(session.finishPublication({ publicationId: firstId }), /body failed declared SHA-256 integrity/u);
		assert.equal(await session.readProjectBundle(project.id), null);
		const paths = createSoundscaperDesktopProjectLibraryPaths(root);
		assert.deepEqual(await filesystem.readdir(join(paths.libraryRoot, 'stage')), []);

		const retryId = 'd'.repeat(48);
		await session.beginPublication({ ...request, publicationId: retryId });
		assert.equal((await session.writePublicationChunk({ publicationId: retryId, bodyIndex: 0, offset: 0, bytes })).complete, true);
		const saved = await session.finishPublication({ publicationId: retryId });
		assert.deepEqual(await session.readProjectBundle(project.id), saved);
		const path = join(paths.managedMediaRoot, freezeRelativeFileForSoundscaperDesktopLibraryBinding(bodies[0]!.bindingId));
		assert.deepEqual(new Uint8Array(await readFile(path)), bytes);
	} finally { await main.close(); }
});

async function publicationFixture(context: { after(callback: () => Promise<void>): void }) {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-no-hardlink-'));
	context.after(() => rm(root, { recursive: true, force: true }));
	const paths = createSoundscaperDesktopProjectLibraryPaths(root);
	const bodyBytes = Uint8Array.from([1, 2, 3, 4]);
	const bodySha256 = digest(bodyBytes);
	const binding = createSoundscaperDesktopLibraryFreezeMediaBinding('freeze-source', 'freeze-store',
		bodyBytes.byteLength, bodySha256);
	const mediaPath = join(paths.managedMediaRoot, binding.relativeFile);
	await mkdir(dirname(mediaPath), { recursive: true });
	await writeFile(mediaPath, bodyBytes);
	const document = '{"id":"project","revision":1}';
	const plan = {
		document,
		projectRelativeFile: `entry0001/1-${digest(new TextEncoder().encode(document))}.json`,
		bundle: { project: { sha256: digest(new TextEncoder().encode(document)) } },
		bodies: [{
			bodyId: binding.id,
			mediaRelativeFile: binding.relativeFile,
			descriptor: { byteLength: bodyBytes.byteLength, sha256: bodySha256 },
			chunks: { [Symbol.asyncIterator]() { throw new Error('Reused PCM was streamed'); } },
		}],
	} as unknown as SoundscaperDesktopProjectLibraryPublicationPlan;
	return { paths, plan, mediaPath, bodyBytes, document, transactionId: 'a'.repeat(48) };
}

function digest(bytes: Uint8Array): string {
	return createHash('sha256').update(bytes).digest('hex');
}

function frozenProject(contentSha256: string) {
	const live = createAudioSource({
		id: 'live-source', storageKey: 'live-storage', contentSha256: 'b'.repeat(64),
		frameCount: 4, channelCount: 2, sampleRate: 48_000, originalSampleRate: 48_000,
		sampleFormat: 'float32', chunkFrames: 65_536,
	});
	const freeze = createAudioSource({
		id: 'freeze-source', storageKey: 'freeze-storage', contentSha256,
		frameCount: 4, channelCount: 2, sampleRate: 48_000, originalSampleRate: 48_000,
		sampleFormat: 'float32', chunkFrames: 65_536,
	});
	const clip = createAudioClip({
		id: 'live-clip', sourceId: live.id, title: 'Live clip', timelineStartFrame: 0,
		durationFrames: 4, sourceStartFrame: 0, sourceDurationFrames: 4,
	});
	const track = createAudioTrack({
		id: 'frozen-track', name: 'Frozen track', clipIds: [clip.id],
		audioFreeze: {
			schemaVersion: 1, derivedSourceId: freeze.id,
			inputDigestSha256: '1'.repeat(64), rackDigestSha256: '2'.repeat(64),
			automationDigestSha256: '3'.repeat(64), freshnessDigestSha256: '4'.repeat(64),
			renderStartFrame: 0, renderFrameCount: 4, capturePosition: 'post-insert-pre-strip',
		},
	});
	return createSoundscaperProject({
		id: 'no-hardlink-project', title: 'Original project', sources: [live, freeze], clips: [clip],
		tracks: [track], sequences: [{ id: 'main-sequence', trackIds: [track.id] }],
		primarySequenceId: 'main-sequence',
	});
}

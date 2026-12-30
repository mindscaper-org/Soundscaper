/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { open, rm, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import {
	registerSoundscaperDesktopProjectLibraryMainIpc,
	SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS as CHANNELS,
} from '../desktop/soundscaper-project-library-main-ipc.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import type { SoundscaperDesktopProjectLibraryTransferBundle } from '../desktop/soundscaper-project-library-transfer-contract.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { deferred, remainsPending, deferred as createTestDeferred } from './helpers/async-test-control.ts';
import { allocateTestTempDirectory } from './helpers/test-temp-directory.ts';

test('revoking a renderer before it connects prevents a later library handshake', async (context) => {
	const fixture = await ipcFixture(context);
	const renderer = {};
	await fixture.registration.revokeOwner(renderer);
	assert.throws(() => fixture.connect(renderer), /handshake.*(refused|settled)/iu);
	assert.equal(fixture.main.snapshot().activeSessions, 0);
});

test('repeated renderer revocation and IPC disposal wait for the in-flight session close', async (context) => {
	const fixture = await ipcFixture(context);
	const renderer = {};
	const { promise: closing, resolve: closeStarted } = createTestDeferred<void>();
	const { promise: blocked, resolve: unblock } = createTestDeferred<void>();
	const open = SoundscaperDesktopProjectLibraryMain.prototype.openSession;
	let closedSessions = 0;
	let reentrant: Promise<void> | undefined;
	const mocked = context.mock.method(SoundscaperDesktopProjectLibraryMain.prototype, 'openSession',
		function (this: SoundscaperDesktopProjectLibraryMain, handshake: unknown) {
			const session = open.call(this, handshake);
			return {
				async close() {
					reentrant = fixture.registration.revokeOwner(renderer);
					closeStarted();
					await blocked;
					await session.close();
					closedSessions += 1;
				},
			};
		});
	fixture.connect(renderer);
	mocked.mock.restore();
	const retiring = fixture.registration.revokeOwner(renderer);
	await closing;
	assert.equal(reentrant, retiring);
	const first = retiring.then(() => closedSessions);
	const second = fixture.registration.revokeOwner(renderer).then(() => closedSessions);
	const dispose = fixture.registration.dispose().then(() => closedSessions);
	const repeated = fixture.registration.dispose().then(() => closedSessions);
	await Promise.resolve();
	unblock();
	assert.deepEqual(await Promise.all([first, second, dispose, repeated]), [1, 1, 1, 1]);
	assert.equal(fixture.main.snapshot().activeSessions, 0);
});

test('IPC disposal is installed before a session can re-enter the registry during close', async context => {
	const fixture = await ipcFixture(context);
	const open = SoundscaperDesktopProjectLibraryMain.prototype.openSession;
	let reentrant: Promise<void> | undefined;
	const mocked = context.mock.method(SoundscaperDesktopProjectLibraryMain.prototype, 'openSession', function (
		this: SoundscaperDesktopProjectLibraryMain, handshake: unknown,
	) {
		const session = open.call(this, handshake);
		return {
			close() {
				reentrant = fixture.registration.dispose();
				assert.throws(() => fixture.connect({}), /main IPC is disposed/u);
				return session.close();
			},
		};
	});
	fixture.connect({});
	mocked.mock.restore();
	const disposal = fixture.registration.dispose();
	await disposal;
	assert.equal(reentrant, disposal);
	assert.equal(fixture.main.snapshot().activeSessions, 0);
});

test('native library close joins the real file read of an already retiring renderer', { timeout: 10_000 }, async context => {
	const { appDataPath, main, registration, handlers, connect } = await ipcFixture(context);
	const renderer = {};
	connect(renderer);
	const project = createSoundscaperProject({ id: 'retiring-native-reader', title: 'Saved before window reload' });
	const publicationId = 'c'.repeat(48);
	await handlers.get(CHANNELS.beginPublication)!(renderer, {
		publicationId, expectedMetadataRevision: 0, expectedProject: null, project, bodies: [],
	});
	const saved = await handlers.get(CHANNELS.finishPublication)!(renderer, { publicationId }) as SoundscaperDesktopProjectLibraryTransferBundle;
	const { libraryRoot } = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
	const probe = await open(join(libraryRoot, 'projects', saved.project.metadataFile), 'r');
	const prototype = Object.getPrototypeOf(probe) as {
		read(buffer: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesRead: number }>;
	};
	const read = prototype.read;
	await probe.close();
	const entered = deferred<FileHandle>();
	const release = deferred<void>();
	const observation = context.mock.method(prototype, 'read', async function (this: FileHandle,
		bytes: Uint8Array, offset: number, length: number, position: number,
	) {
		if (position === 0 && new Error().stack?.includes('inspectSoundscaperDesktopProjectLibraryFile')) {
			entered.resolve(this);
			await release.promise;
		}
		return read.call(this, bytes, offset, length, position);
	});
	const requested = Promise.resolve(handlers.get(CHANNELS.readProjectBundle)!(renderer, project.id));
	const refused = assert.rejects(requested, /main session is closed/u);
	const descriptor = await entered.promise;
	for (let index = 0; index < 15; index++) main.openSession(main.localHandshake);
	const retired = registration.revokeOwner(renderer);
	let closing: Promise<void> | undefined;
	try {
		assert.equal(await remainsPending(retired), true);
		assert.throws(() => handlers.get(CHANNELS.readProjectBundle)!(renderer, project.id), /handshake/u);
		assert.throws(() => main.openSession(main.localHandshake), /main session capacity is exhausted/u);
		closing = main.close();
		assert.equal(await remainsPending(closing), true, 'Main close must wait for the retiring file handle');
		assert.ok(descriptor.fd >= 0);
		assert.equal(main.snapshot().activeSessions, 1);
	} finally {
		release.resolve();
		await Promise.all([refused, retired, closing]);
		observation.mock.restore();
	}
	assert.equal(descriptor.fd, -1);
	assert.equal(main.snapshot().activeSessions, 0);
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const reopened = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'ipc-restart' },
		onLeaseLost: () => undefined, testControl: null,
	});
	try { assert.deepEqual(await reopened.openSession(handshake).readProjectBundle(project.id), saved); }
	finally { await reopened.close(); }
});

for (const retirement of ['Main shutdown', 'renderer revocation', 'IPC disposal'] as const) {
	test(`${retirement} retires a deferred Delete before its SQLite transaction starts`, async context => {
		const { appDataPath, main, registration, handlers, connect } = await ipcFixture(context);
		const renderer = {};
		connect(renderer);
		const project = createSoundscaperProject({ id: 'preserved-before-desktop-shutdown', title: 'The exact saved project' });
		const publicationId = 'c'.repeat(48);
		await handlers.get(CHANNELS.beginPublication)!(renderer, {
			publicationId, expectedMetadataRevision: 0, expectedProject: null, project, bodies: [],
		});
		const saved = await handlers.get(CHANNELS.finishPublication)!(renderer, { publicationId }) as SoundscaperDesktopProjectLibraryTransferBundle;
		const request = {
			projectId: project.id, expectedMetadataRevision: saved.metadataRevision,
			expectedProject: { projectRevision: saved.project.projectRevision, projectSha256: saved.project.sha256 },
		};
		const pending = Promise.resolve(handlers.get(CHANNELS.deleteProject)!(renderer, request))
			.then(() => null, (error: unknown) => error);
		if (retirement === 'renderer revocation') await registration.revokeOwner(renderer);
		else if (retirement === 'IPC disposal') await registration.dispose();
		else await main.close();
		const failure = await pending;
		await main.close();

		using database = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(appDataPath).databasePath);
		const deletionCount = database.prepare('SELECT COUNT(*) AS count FROM metadata_journal');
		assert.equal(deletionCount.get()?.count, 0);
		assert.ok(failure instanceof Error);
		assert.match(failure.message, /main (?:session|service) is closed/u);
		const handshake = createSoundscaperDesktopProjectLibraryHandshake();
		const reopened = await SoundscaperDesktopProjectLibraryMain.start({
			appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'delete-successor' },
			onLeaseLost: () => undefined, testControl: null,
		});
		try {
			const successor = reopened.openSession(handshake);
			assert.deepEqual(await successor.readProjectBundle(project.id), saved);
			assert.deepEqual(await successor.deleteProject(request), {
				projectId: project.id, metadataRevision: saved.metadataRevision + 1, deleted: true,
			});
			assert.equal(await successor.readProjectBundle(project.id), null);
			assert.equal(deletionCount.get()?.count, 1);
		} finally { await reopened.close(); }
	});
}

test('an IPC handler removal failure still retires all sessions and the remaining handlers', async (context) => {
	const failure = new Error('test handler removal failed');
	const fixture = await ipcFixture(context, (channel) => {
		if (channel === CHANNELS.readNativePluginState) throw failure;
	});
	fixture.connect({});
	await assert.rejects(fixture.registration.dispose(), (error) => error === failure);
	assert.equal(fixture.main.snapshot().activeSessions, 0);
	assert.deepEqual([...fixture.handlers.keys()], [CHANNELS.readNativePluginState]);
});

test('IPC registration preserves the setup error and attempts every removal when rollback fails', async (context) => {
	const fixture = await ipcFixture(context);
	const setupFailure = new Error('test handler registration failed');
	const cleanupFailure = new Error('test registration rollback failed');
	const installed: string[] = [];
	const removed: string[] = [];
	assert.throws(() => registerSoundscaperDesktopProjectLibraryMainIpc({
		main: fixture.main,
		ownerFor: (event: unknown) => event,
		handle: (channel: string) => {
			if (installed.length === 3) throw setupFailure;
			installed.push(channel);
		},
		removeHandler: (channel: string) => {
			removed.push(channel);
			if (channel === installed[2]) throw cleanupFailure;
		},
	}), (error) => {
		assert.ok(error instanceof AggregateError);
		assert.equal(error.cause, setupFailure);
		assert.deepEqual(error.errors, [setupFailure, cleanupFailure]);
		return true;
	});
	assert.deepEqual(removed, [...installed].reverse());
});

async function ipcFixture(context: test.TestContext, remove?: (channel: string) => void) {
	const appDataPath = await allocateTestTempDirectory('soundscaper-library-ipc-lifecycle-');
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'ipc-lifecycle' },
		onLeaseLost: () => undefined, testControl: null,
	});
	const handlers = new Map<string, (event: unknown, value?: unknown) => unknown>();
	const registration = registerSoundscaperDesktopProjectLibraryMainIpc({
		main, ownerFor: (event: unknown) => event,
		handle: (channel: string, handler: (event: unknown, value?: unknown) => unknown) => handlers.set(channel, handler),
		removeHandler: (channel: string) => { remove?.(channel); handlers.delete(channel); },
	});
	context.after(async () => {
		try { await registration.dispose().catch(() => undefined); }
		finally {
			try { await main.close(); } finally { await rm(appDataPath, { recursive: true, force: true }); }
		}
	});
	return { appDataPath, main, registration, handlers, connect: (renderer: object) => handlers.get(CHANNELS.handshake)!(renderer, handshake) };
}

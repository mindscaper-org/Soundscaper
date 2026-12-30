/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';

import { SoundscaperDesktopProjectLibraryCatalog } from '../desktop/soundscaper-project-library-catalog.ts';
import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { SoundscaperDesktopProjectLibraryPublicationHost } from '../desktop/soundscaper-project-library-publication-host.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { waitFor } from './helpers/async-test-control.ts';
import { allocateTestTempDirectory } from './helpers/test-temp-directory.ts';

test('a live desktop writer survives a transient SQLite lock during heartbeat', async context => {
	const appDataPath = await allocateTestTempDirectory('soundscaper-renewal-contention-');
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const losses: unknown[] = [];
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'live-contention' },
		onLeaseLost: (error: unknown) => { losses.push(error); }, testControl: { leaseTtlMs: 30_000, renewIntervalMs: 10, checkpoint: null },
	}).catch(async (error: unknown) => { await rm(appDataPath, { recursive: true, force: true }); throw error; });
	context.after(async () => {
		try { await main.close(); }
		finally { await rm(appDataPath, { recursive: true, force: true }); }
	});
	const session = main.openSession(handshake);
	using locker = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(appDataPath).databasePath);
	const readLease = locker.prepare('SELECT lease_id, fencing_token, expires_at_ms FROM library_lease WHERE singleton = 1');
	const initial = readLease.get();
	assert.ok(initial);
	await holdThroughBlockedHeartbeat(context, locker);
	assert.equal(main.snapshot().fenced, false);
	assert.deepEqual(losses, []);
	await waitFor(() => Number(readLease.get()?.expires_at_ms) > Number(initial.expires_at_ms), 'the next heartbeat to renew the lease');
	const current = readLease.get();
	assert.equal(current?.lease_id, initial.lease_id);
	assert.equal(current?.fencing_token, initial.fencing_token);
	const project = createSoundscaperProject({ id: 'renewed-live-project', title: 'Save after contention' });
	const publicationId = 'c'.repeat(48);
	await session.beginPublication({ publicationId, expectedMetadataRevision: 0, expectedProject: null, project, bodies: [] });
	const saved = await session.finishPublication({ publicationId });
	assert.equal(saved.document, JSON.stringify(project));
	assert.deepEqual(await session.readProjectBundle(project.id), saved);
	assert.deepEqual(losses, []);

	const expiresAtMs = Number(readLease.get()?.expires_at_ms);
	assert.ok(Number.isSafeInteger(expiresAtMs));
	const clock = context.mock.method(Date, 'now', () => expiresAtMs);
	try {
		await holdThroughBlockedHeartbeat(context, locker);
		assert.equal(main.snapshot().fenced, true);
		assert.equal(losses.length, 1);
		assert.throws(() => main.openSession(handshake), /lost its writer fence/u);
	} finally { clock.mock.restore(); }
});

test('Desktop library startup survives transient heartbeat contention during recovery', async context => {
	const appDataPath = await allocateTestTempDirectory('soundscaper-startup-renewal-contention-');
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	let reportRecovery!: () => void;
	let finishRecovery!: () => void;
	const paused = new Promise<void>(resolve => { reportRecovery = resolve; });
	const resume = new Promise<void>(resolve => { finishRecovery = resolve; });
	const reclaimStorage = SoundscaperDesktopProjectLibraryPublicationHost.prototype.reclaimStorage;
	const probe = context.mock.method(SoundscaperDesktopProjectLibraryPublicationHost.prototype, 'reclaimStorage', async function (
		this: SoundscaperDesktopProjectLibraryPublicationHost,
	) {
		const result = await reclaimStorage.call(this);
		reportRecovery();
		await resume;
		return result;
	});
	const starting = SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'startup-renewal-contention' },
		onLeaseLost: () => undefined, testControl: { leaseTtlMs: 30_000, renewIntervalMs: 10, checkpoint: null },
	});
	context.after(async () => {
		finishRecovery();
		probe.mock.restore();
		try { await (await starting.catch(() => null))?.close(); }
		finally { await rm(appDataPath, { recursive: true, force: true }); }
	});
	await Promise.race([paused, starting]);
	using locker = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(appDataPath).databasePath);
	await holdThroughBlockedHeartbeat(context, locker);
	finishRecovery();
	const main = await starting;
	assert.equal(main.snapshot().fenced, false);
	assert.deepEqual(await main.openSession(handshake).listProjects(), { metadataRevision: 0, projects: [] });
});

async function holdThroughBlockedHeartbeat(context: TestContext, locker: DatabaseSync): Promise<void> {
	const renew = SoundscaperDesktopProjectLibraryCatalog.prototype.renewLease;
	const failedAttempts: unknown[] = [];
	const probe = context.mock.method(SoundscaperDesktopProjectLibraryCatalog.prototype, 'renewLease', function (
		this: SoundscaperDesktopProjectLibraryCatalog, ...args: Parameters<typeof renew>
	) {
		try { return renew.apply(this, args); }
		catch (error) { failedAttempts.push(error); throw error; }
	});
	locker.exec('BEGIN IMMEDIATE');
	try {
		await waitFor(() => failedAttempts.length > 0, 'a real SQLite lock to block the renewal');
		const failure = failedAttempts[0];
		assert.ok(failure instanceof Error && 'errcode' in failure && 'code' in failure);
		assert.equal(failure.code, 'ERR_SQLITE_ERROR');
		assert.equal(failure.errcode, 5);
	} finally {
		locker.exec('ROLLBACK');
		probe.mock.restore();
	}
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { RendererSaveOwnership } from '../desktop/renderer-save-owner.js';
import { SOUNDSCAPER_DELIVERY_MAIN_CHANNELS as CHANNELS } from '../desktop/soundscaper-delivery-main-channels.ts';
import { registerSoundscaperDeliveryMainIpc } from '../desktop/soundscaper-delivery-main-ipc.ts';
import { observeSoundscaperDeliveryRoot } from '../desktop/soundscaper-delivery-root.ts';
import { SoundscaperDeliveryService } from '../desktop/soundscaper-delivery-service.ts';
import { SoundscaperDeliveryContractError } from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import { deferred } from './helpers/async-test-control.ts';
import { PROJECT } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { admission, authority, completeDelivery, deliveryDescription, sealDelivery } from './helpers/soundscaper-delivery-claim-fixture.ts';
import { createSoundscaperDeliveryFilesystemFixture } from './helpers/soundscaper-delivery-filesystem-fixture.ts';
import { allocateTestTempDirectory } from './helpers/test-temp-directory.ts';

const NEXT_PROJECT = Object.freeze({ projectId: 'next-album', projectRevision: 4, projectSha256: 'b'.repeat(64) });

test('a replaced renderer cannot add a delivery destination from its open picker', { timeout: 5000 }, async (context) => {
	const fixture = await destinationFixture(context);
	const originalEvents = fixture.service.events();
	const picker = fixture.holdPicker();
	const retired = fixture.invoke(CHANNELS.selectRoot).catch((error: unknown) => error);
	await picker.entered;
	await fixture.replaceOwner();
	picker.release();
	const result = await retired;
	assert.deepEqual(fixture.roots(), [], 'the replaced renderer must leave no persisted directory grant');
	assert.deepEqual(fixture.service.events(), originalEvents);
	assert.equal(fixture.observations(), 0, 'a retired picker result requires no filesystem observation');
	assert.ok(result instanceof Error);
	assert.match(result.message, /owner/iu);

	fixture.cancelNextPicker();
	assert.equal(await fixture.invoke(CHANNELS.selectRoot), null);
	assert.deepEqual(fixture.roots(), []);
	const current = await fixture.chooseRoot();
	assert.deepEqual(fixture.roots(), [{ grantId: current.grantId, revokedAt: null }]);
	assert.equal(fixture.observations(), 1);
});

test('a replaced renderer cannot reauthorize a persisted job during directory observation', { timeout: 5000 }, async (context) => {
	const fixture = await destinationFixture(context);
	const { grantId } = await fixture.chooseRoot();
	const description = deliveryDescription(grantId);
	const queued = await fixture.service.enqueue(description, null, admission(description));
	assert.equal(await fixture.service.revokeRoot(grantId), true);
	assert.equal(fixture.service.list({ currentProjectIdentity: PROJECT }).entries[0]?.state, 'needs-authorization');
	const originalRoots = fixture.roots();
	const originalEvents = fixture.service.events();

	const observation = fixture.holdObservation();
	const retired = fixture.invoke(CHANNELS.reauthorizeRoot, { grantId }).catch((error: unknown) => error);
	await observation.entered;
	await fixture.replaceOwner(2);
	observation.release();
	const result = await retired;
	assert.deepEqual(fixture.roots(), originalRoots, 'the persisted root grant must stay revoked');
	assert.deepEqual(fixture.service.events(), originalEvents);
	assert.equal(fixture.service.list({ currentProjectIdentity: PROJECT }).entries[0]?.state, 'needs-authorization');
	assert.ok(result instanceof Error);
	assert.match(result.message, /owner|active renderer document/iu);

	assert.deepEqual(await fixture.invoke(CHANNELS.reauthorizeRoot, { grantId }), { grantId });
	assert.deepEqual(fixture.roots(), [{ grantId, revokedAt: null }]);
	const claim = await fixture.service.claimNext(authority(description), queued.jobId);
	assert.ok(claim);
	await sealDelivery(fixture.service, claim.claimId);
	assert.equal((await completeDelivery(fixture.service, claim)).state, 'completed');
	assert.deepEqual(await readFile(join(fixture.output, 'preflight.wav')), Buffer.from([1, 2, 3, 4]));
});

for (const retirement of ['renderer replacement', 'project close'] as const) {
	test(`enqueue refuses ${retirement} during the saved-project read`, { timeout: 5000 }, async context => {
		const fixture = await destinationFixture(context);
		const { grantId } = await fixture.chooseRoot();
		const request = deliveryDescription(grantId);
		const batch = { items: [{ description: request, batch: null }], admission: admission(request) };
		const bind = () => fixture.invoke(CHANNELS.projectIdentity, { projectId: PROJECT.projectId });
		assert.deepEqual(await bind(), PROJECT);
		const before = fixture.service.events();
		const savedRead = fixture.holdSavedProjectRead();
		const pending = fixture.invoke(CHANNELS.enqueueBatch, batch).then(() => null, (error: unknown) => error);
		try {
			await savedRead.entered;
			if (retirement === 'renderer replacement') await fixture.replaceOwner(2);
			else assert.equal(await fixture.invoke(CHANNELS.projectIdentity, { projectId: null }), null);
		} finally { savedRead.release(); }
		const failure = await pending;
		assert.deepEqual(fixture.service.list({ currentProjectIdentity: PROJECT }).entries, []);
		assert.deepEqual(fixture.service.events(), before);
		assert.ok(failure instanceof SoundscaperDeliveryContractError);
		assert.equal(failure.code, 'stale-project');

		assert.deepEqual(await bind(), PROJECT);
		await fixture.invoke(CHANNELS.enqueueBatch, batch);
		const entries = fixture.service.list({ currentProjectIdentity: PROJECT }).entries;
		assert.equal(entries.length, 1);
		const claim = await fixture.service.claimNext(authority(request), entries[0]!.jobId);
		assert.ok(claim);
		await sealDelivery(fixture.service, claim.claimId);
		assert.equal((await completeDelivery(fixture.service, claim)).state, 'completed');
		assert.deepEqual(await readFile(join(fixture.output, 'preflight.wav')), Buffer.from([1, 2, 3, 4]));
	});
}

test('switching a Delivery Queue project drops the previous binding while the next authority is being read', { timeout: 5000 }, async context => {
	const fixture = await destinationFixture(context);
	const { grantId } = await fixture.chooseRoot();
	const originalDescription = deliveryDescription(grantId);
	const enqueue = (description: typeof originalDescription) => fixture.invoke(CHANNELS.enqueueBatch,
		{ items: [{ description, batch: null }], admission: admission(description) });
	const bind = (projectId: string) => fixture.invoke(CHANNELS.projectIdentity, { projectId });
	assert.deepEqual(await bind(PROJECT.projectId), PROJECT);
	const refreshing = fixture.holdOpenProjectRead();
	const refresh = bind(PROJECT.projectId);
	try {
		await Promise.race([refreshing.entered, refresh.then(() => assert.fail('The refresh did not read current authority'))]);
		assert.deepEqual(await fixture.invoke(CHANNELS.list, { currentProjectIdentity: PROJECT }),
			fixture.service.list({ currentProjectIdentity: PROJECT }));
	} finally { refreshing.release(); }
	assert.deepEqual(await refresh, PROJECT);

	const sequenceBefore = fixture.service.events().nextSequence;
	const switching = fixture.holdOpenProjectRead();
	const changed = bind(NEXT_PROJECT.projectId);
	let late: unknown;
	let queuedDuringSwitch: number;
	let wroteEvents: boolean;
	try {
		await Promise.race([switching.entered, changed.then(() => assert.fail('The switch did not read the replacement authority'))]);
		late = await enqueue(originalDescription).then(() => null, (error: unknown) => error);
		queuedDuringSwitch = fixture.service.list().entries.length;
		wroteEvents = fixture.service.events().nextSequence !== sequenceBefore;
	} finally { switching.release(); }
	assert.deepEqual(await changed, NEXT_PROJECT);
	const nextDescription = { ...originalDescription, projectIdentity: NEXT_PROJECT };
	await enqueue(nextDescription);
	const nextEntry = fixture.service.list({ currentProjectIdentity: NEXT_PROJECT }).entries.find(row =>
		row.projectIdentity.projectId === NEXT_PROJECT.projectId);
	assert.ok(nextEntry);
	const claimed = await fixture.service.claimNext(authority(nextDescription), nextEntry.jobId);
	assert.ok(claimed);
	await sealDelivery(fixture.service, claimed.claimId);
	assert.equal((await completeDelivery(fixture.service, claimed)).state, 'completed');
	assert.deepEqual(await readFile(join(fixture.output, 'preflight.wav')), Buffer.from([1, 2, 3, 4]));
	assert.deepEqual({ queuedDuringSwitch, wroteEvents }, { queuedDuringSwitch: 0, wroteEvents: false });
	assert.ok(late instanceof SoundscaperDeliveryContractError);
	assert.equal(late.code, 'stale-project');
});

async function destinationFixture(context: TestContext) {
	const root = await allocateTestTempDirectory('soundscaper-delivery-destination-owner-');
	const databasePath = join(root, 'delivery.sqlite');
	const output = join(root, 'outputs');
	const filesystem = createSoundscaperDeliveryFilesystemFixture(join(root, 'staging'));
	const picker = pauseOnce();
	const observation = pauseOnce();
	const savedProjectRead = pauseOnce();
	const openProjectRead = pauseOnce();
	const identityFor = (id: string) => id === PROJECT.projectId ? PROJECT : id === NEXT_PROJECT.projectId ? NEXT_PROJECT : null;
	let observations = 0;
	let canceled = false;
	const cleanup: { service?: SoundscaperDeliveryService; registration?: ReturnType<typeof registerSoundscaperDeliveryMainIpc> } = {};
	context.after(async () => {
		try { await cleanup.registration?.dispose(); } finally {
			try { await cleanup.service?.close(); } finally { await rm(root, { recursive: true, force: true }); }
		}
	});
	await mkdir(output);
	const activeService = await SoundscaperDeliveryService.start({
		databasePath, filesystem,
		readProjectIdentity: async (projectId) => {
			await savedProjectRead.wait();
			return identityFor(projectId);
		},
		observeRoot: async (path) => {
			observations += 1;
			const observed = await observeSoundscaperDeliveryRoot(path);
			await observation.wait();
			return observed;
		},
	});
	cleanup.service = activeService;

	const handlers = new Map<string, (event: unknown, value: unknown) => unknown>();
	const ownership = new RendererSaveOwnership();
	const sender = {};
	let event = { sender, processId: 1, frameId: 1 };
	ownership.activate({ webContents: sender, processId: event.processId, frameId: event.frameId });
	const activeRegistration = registerSoundscaperDeliveryMainIpc({
		handle: (channel, handler) => { handlers.set(channel, handler); },
		removeHandler: (channel) => { handlers.delete(channel); },
		on: () => undefined, removeListener: () => undefined,
		ownerFor: (request) => ownership.ownerFor(request), service: activeService,
		readProjectAuthority: async projectId => {
			await openProjectRead.wait();
			const projectIdentity = identityFor(projectId);
			return projectIdentity && { projectIdentity, projectName: 'Album' };
		},
		dialog: { showOpenDialog: async () => {
			await picker.wait();
			const result = { canceled, filePaths: canceled ? [] : [output] };
			canceled = false;
			return result;
		} },
		windowFor: () => ({}),
	});
	cleanup.registration = activeRegistration;
	const invoke = async (channel: string, value?: unknown) => handlers.get(channel)!(event, value);
	return {
		service: activeService, output, invoke,
		holdPicker: picker.hold, holdObservation: observation.hold,
		holdSavedProjectRead: savedProjectRead.hold,
		holdOpenProjectRead: openProjectRead.hold,
		observations: () => observations,
		cancelNextPicker: () => { canceled = true; },
		async replaceOwner(frameId = event.frameId) {
			const { revokedOwner } = ownership.activate({ webContents: sender, processId: event.processId, frameId });
			assert.ok(revokedOwner);
			event = { ...event, frameId };
			await activeRegistration.revokeOwner(revokedOwner);
		},
		async chooseRoot() {
			const result = await invoke(CHANNELS.selectRoot) as { grantId: string };
			assert.match(result.grantId, /^[0-9a-f]{48}$/u);
			return result;
		},
		roots() {
			const database = new DatabaseSync(databasePath, { readOnly: true });
			try {
				return database.prepare('SELECT grant_id, revoked_at_ms FROM delivery_roots ORDER BY grant_id').all()
					.map((row) => ({ grantId: row.grant_id, revokedAt: row.revoked_at_ms }));
			} finally { database.close(); }
		},
	};
}

function pauseOnce() {
	let gate: { entered: ReturnType<typeof deferred<void>>; released: ReturnType<typeof deferred<void>> } | undefined;
	return {
		hold() {
			const waiting = { entered: deferred<void>(), released: deferred<void>() };
			gate = waiting;
			return { entered: waiting.entered.promise, release: waiting.released.resolve };
		},
		async wait() {
			const waiting = gate;
			gate = undefined;
			waiting?.entered.resolve();
			await waiting?.released.promise;
		},
	};
}

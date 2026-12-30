/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { SOUNDSCAPER_DELIVERY_DATABASE_FILE_NAME } from '../desktop/soundscaper-delivery-database.ts';
import {
	SOUNDSCAPER_DELIVERY_MAIN_CHANNELS as CHANNELS, SOUNDSCAPER_DELIVERY_WORKER_PORT_CHANNEL,
} from '../desktop/soundscaper-delivery-main-channels.ts';
import { registerSoundscaperDeliveryMainIpc, type SoundscaperDeliveryMainIpcOptions } from '../desktop/soundscaper-delivery-main-ipc.ts';
import { SoundscaperDeliveryService } from '../desktop/soundscaper-delivery-service.ts';
import { PROJECT } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { admission, deliveryDescription } from './helpers/soundscaper-delivery-claim-fixture.ts';
import { createSoundscaperDeliveryFilesystemFixture } from './helpers/soundscaper-delivery-filesystem-fixture.ts';
import { allocateTestTempDirectory } from './helpers/test-temp-directory.ts';

test('a failed delivery registration removes its installed handlers so retry can open the same native queue', async context => {
	const appDataPath = await allocateTestTempDirectory('soundscaper-delivery-registration-');
	const service = await SoundscaperDeliveryService.start({
		databasePath: join(appDataPath, 'delivery.sqlite'), readProjectIdentity: () => null,
		filesystem: createSoundscaperDeliveryFilesystemFixture(join(appDataPath, 'private')),
	}).catch(async (error: unknown) => { await rm(appDataPath, { recursive: true, force: true }); throw error; });
	context.after(async () => {
		try { await service.close(); }
		finally { await rm(appDataPath, { recursive: true, force: true }); }
	});
	const duplicate = new Error('Attempted to register a second queue list handler');
	const foreignHandler = async () => ({ marker: 'prior registration' });
	const handlers = new Map<string, Parameters<SoundscaperDeliveryMainIpcOptions['handle']>[1]>([[CHANNELS.list, foreignHandler]]);
	const listeners = new Set<Parameters<SoundscaperDeliveryMainIpcOptions['on']>[1]>();
	const owner = {};
	const options: SoundscaperDeliveryMainIpcOptions = {
		service, ownerFor: () => owner, readProjectAuthority: () => null,
		dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) }, windowFor: () => ({}),
		handle(channel, handler) {
			if (handlers.has(channel)) throw duplicate;
			handlers.set(channel, handler);
		},
		removeHandler: channel => { handlers.delete(channel); },
		on(channel, listener) {
			assert.equal(channel, SOUNDSCAPER_DELIVERY_WORKER_PORT_CHANNEL);
			listeners.add(listener);
		},
		removeListener: (_channel, listener) => { listeners.delete(listener); },
	};
	assert.throws(() => registerSoundscaperDeliveryMainIpc(options), error => error === duplicate);
	assert.deepEqual([...handlers], [[CHANNELS.list, foreignHandler]]);
	assert.equal(listeners.size, 0);

	const cleanupFailure = new Error('Electron refused to remove one abandoned handler');
	assert.throws(() => registerSoundscaperDeliveryMainIpc({
		...options,
		removeHandler(channel) {
			if (channel === CHANNELS.projectIdentity) throw cleanupFailure;
			options.removeHandler(channel);
		},
	}), error => error instanceof AggregateError && error.cause === duplicate
		&& error.errors[0] === duplicate && error.errors[1] === cleanupFailure);
	assert.deepEqual([...handlers.keys()], [CHANNELS.list, CHANNELS.projectIdentity]);
	const abandoned = handlers.get(CHANNELS.projectIdentity);
	assert.ok(abandoned);
	await assert.rejects(abandoned(owner) as Promise<unknown>, /IPC is disposed/u);
	assert.equal(listeners.size, 0);
	handlers.delete(CHANNELS.projectIdentity);
	handlers.delete(CHANNELS.list);

	const workerFailure = new Error('Electron refused to attach the delivery worker listener');
	assert.throws(() => registerSoundscaperDeliveryMainIpc({ ...options, on() { throw workerFailure; } }), error => error === workerFailure);
	assert.equal(handlers.size, 0);
	assert.equal(listeners.size, 0);

	const registration = registerSoundscaperDeliveryMainIpc(options);
	try {
		assert.equal(listeners.size, 1);
		assert.deepEqual(await handlers.get(CHANNELS.list)?.(owner), { entries: [], paused: false, nextCursor: null });
	} finally { await registration.dispose(); }
	assert.equal(handlers.size, 0);
	assert.equal(listeners.size, 0);
});

test('a delivery teardown failure still retires IPC and releases the persisted queue', async context => {
	const appDataPath = await allocateTestTempDirectory('soundscaper-delivery-teardown-');
	const services = new Set<SoundscaperDeliveryService>();
	context.after(async () => {
		try { await Promise.all([...services].map(service => service.close())); }
		finally { await rm(appDataPath, { recursive: true, force: true }); }
	});
	const registrationUrl = new URL('../desktop/soundscaper-delivery-registration.mjs', import.meta.url).href;
	const compiledPrefix = './project-library-runtime/desktop/';
	const hooks = registerHooks({ resolve(specifier, options, nextResolve) {
		if (options.parentURL === registrationUrl && specifier.startsWith(compiledPrefix)) {
			return nextResolve(`./${specifier.slice(compiledPrefix.length).replace(/\.js$/u, '.ts')}`, options);
		}
		return nextResolve(specifier, options);
	} });
	const { startSoundscaperDeliveryRegistration } = await import('../desktop/soundscaper-delivery-registration.mjs')
		.finally(() => { hooks.deregister(); });
	const startService = SoundscaperDeliveryService.start;
	context.mock.method(SoundscaperDeliveryService, 'start', async (options: Parameters<typeof startService>[0]) => {
		const service = await startService(options);
		services.add(service);
		return service;
	});
	const owner = {};
	const handlers = new Map<string, Parameters<SoundscaperDeliveryMainIpcOptions['handle']>[1]>();
	const listeners = new Set<Parameters<SoundscaperDeliveryMainIpcOptions['on']>[1]>();
	const removalError = new Error('test delivery handler removal failed');
	let failRemoval = true;
	const options = {
		productId: 'soundscaper', releaseChannel: 'preview', userDataPath: appDataPath,
		instanceId: 'delivery-teardown', processId: process.pid,
		nativePayloadLocation: { applicationRoot: appDataPath },
		projectLibraryRuntime: { soundscaperDeliveryProjectAuthority: () => ({
			readProjectAuthority: () => ({ projectIdentity: PROJECT, projectName: 'Album master' }),
		}) },
		projectFiles: { deliveryDigest: () => Promise.resolve(PROJECT.projectSha256) },
		ownerFor: () => owner, windowFor: () => ({}),
		dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [appDataPath] }) },
		handle(channel: string, handler: Parameters<SoundscaperDeliveryMainIpcOptions['handle']>[1]) {
			assert.equal(handlers.has(channel), false);
			handlers.set(channel, handler);
		},
		removeHandler(channel: string) {
			if (failRemoval && channel === CHANNELS.projectIdentity) throw removalError;
			handlers.delete(channel);
		},
		on(_channel: string, listener: Parameters<SoundscaperDeliveryMainIpcOptions['on']>[1]) { listeners.add(listener); },
		removeListener(_channel: string, listener: Parameters<SoundscaperDeliveryMainIpcOptions['on']>[1]) { listeners.delete(listener); },
	};
	const registration = await startSoundscaperDeliveryRegistration(options);
	assert.ok(registration);
	await handlers.get(CHANNELS.projectIdentity)!(owner, { projectId: PROJECT.projectId });
	const grant = await handlers.get(CHANNELS.selectRoot)!(owner) as { grantId: string };
	const description = deliveryDescription(grant.grantId);
	await handlers.get(CHANNELS.enqueueBatch)!(owner, { items: [{ description, batch: null }], admission: admission(description) });
	const original = await handlers.get(CHANNELS.list)!(owner);
	assert.equal(listeners.size, 1);
	await assert.rejects(registration.dispose(), error => error === removalError);
	using database = new DatabaseSync(join(appDataPath, SOUNDSCAPER_DELIVERY_DATABASE_FILE_NAME));
	assert.equal(database.prepare('SELECT active FROM delivery_writer_lease WHERE singleton = 1').get()?.active, 0);
	assert.deepEqual([...handlers.keys()], [CHANNELS.projectIdentity]);
	assert.equal(listeners.size, 0);
	await assert.rejects(handlers.get(CHANNELS.projectIdentity)!(owner) as Promise<unknown>, /IPC is disposed/u);

	failRemoval = false;
	options.removeHandler(CHANNELS.projectIdentity);
	await context.test('failed startup keeps both the IPC error and the queue shutdown error', async child => {
		const registrationError = new Error('test delivery list handler already registered');
		const refused = { ...options, handle(channel: string, handler: Parameters<SoundscaperDeliveryMainIpcOptions['handle']>[1]) {
			if (channel === CHANNELS.list) throw registrationError;
			options.handle(channel, handler);
		} };
		await assert.rejects(startSoundscaperDeliveryRegistration(refused), error => error === registrationError);
		assert.equal(handlers.size, 0);
		const shutdownError = new Error('test delivery SQLite close reported a failure');
		const close = DatabaseSync.prototype.close;
		const failedClose = child.mock.method(DatabaseSync.prototype, 'close', function (this: DatabaseSync) {
			close.call(this);
			throw shutdownError;
		});
		try {
			await assert.rejects(startSoundscaperDeliveryRegistration(refused), (error: unknown) => error instanceof AggregateError
				&& error.cause === registrationError && error.errors[0] === registrationError && error.errors[1] === shutdownError);
		} finally { failedClose.mock.restore(); }
		assert.equal(failedClose.mock.callCount(), 1);
		assert.equal(database.prepare('SELECT active FROM delivery_writer_lease WHERE singleton = 1').get()?.active, 0);
		assert.equal(handlers.size, 0);
		assert.equal(listeners.size, 0);
	});
	const reopened = await startSoundscaperDeliveryRegistration({ ...options, instanceId: 'delivery-teardown-reopened' });
	assert.ok(reopened);
	try {
		await handlers.get(CHANNELS.projectIdentity)!(owner, { projectId: PROJECT.projectId });
		assert.deepEqual(await handlers.get(CHANNELS.list)!(owner), original);
	} finally { await reopened.dispose(); }
	assert.equal(handlers.size, 0);
	assert.equal(listeners.size, 0);
});

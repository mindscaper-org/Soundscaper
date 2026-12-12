/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
	SOUNDSCAPER_DELIVERY_MAIN_CHANNELS as CHANNELS, SOUNDSCAPER_DELIVERY_WORKER_PORT_CHANNEL,
} from '../desktop/soundscaper-delivery-main-channels.ts';
import { registerSoundscaperDeliveryMainIpc, type SoundscaperDeliveryMainIpcOptions } from '../desktop/soundscaper-delivery-main-ipc.ts';
import { SoundscaperDeliveryService } from '../desktop/soundscaper-delivery-service.ts';
import { createSoundscaperDeliveryFilesystemFixture } from './helpers/soundscaper-delivery-filesystem-fixture.ts';

test('a failed delivery registration removes its installed handlers so retry can open the same native queue', async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-registration-'));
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

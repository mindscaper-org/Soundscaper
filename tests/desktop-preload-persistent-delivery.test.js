/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readDesktopPreloadSource } from './helpers/desktop-preload-source.mjs';
import test from 'node:test';
import vm from 'node:vm';
import { MessageChannel } from 'node:worker_threads';

import { IPC } from '../desktop/constants.js';

test('the desktop preload bundle and shared channel inventory omit the retired transport', async () => {
	const preload = await readDesktopPreloadSource();
	const retiredEndpoint = /persistentDelivery|soundscaper:v1:delivery:|soundscaper-persistent-delivery-worker-connect-v1/u;
	assert.equal(retiredEndpoint.test(preload), false, 'retired endpoint in the bundled preload');
	assert.deepEqual(Object.values(IPC).filter((channel) => channel.startsWith('soundscaper:v1:delivery:')), []);
});

test('the Framescaper sandbox ignores a retired worker request', async () => {
	const calls = [];
	const fixture = await loadFramescaperPreload((...args) => { calls.push(args); });
	assert.equal(Object.hasOwn(fixture.bridge.v1, 'persistentDelivery'), false);
	assert.equal(Object.hasOwn(fixture.framescaperBridge.v1, 'persistentDelivery'), false);
	const { port1, port2 } = new MessageChannel();
	try {
		fixture.dispatch(workerConnection(fixture.window, port1));
		assert.deepEqual(calls, []);
	} finally {
		port1.close();
		port2.close();
	}
});

function workerConnection(source, port) {
	return {
		source, ports: [port], data: { type: 'soundscaper-persistent-delivery-worker-connect-v1', request: {
			jobId: '2'.repeat(48), currentAuthority: {
				projectIdentity: { projectId: 'album-project', projectRevision: 7, projectSha256: 'a'.repeat(64) },
				planFingerprint: 'b'.repeat(64),
			},
		} },
	};
}

async function loadFramescaperPreload(onIpc) {
	const exposed = new Map();
	const messageListeners = [];
	const mainWindow = {
		location: { origin: 'file://' },
		addEventListener: (type, listener) => {
			if (type === 'message') messageListeners.push(listener);
		},
	};
	const source = await readDesktopPreloadSource();
	vm.runInNewContext(source, {
		AbortSignal, ArrayBuffer, Object, Promise, RangeError, Set, String, TypeError, Uint8Array, URL,
		structuredClone, window: mainWindow, process: { argv: ['--soundscaper-product=framescaper'] },
		require: (specifier) => {
			assert.equal(specifier, 'electron');
			return {
				contextBridge: { exposeInMainWorld: (name, value) => exposed.set(name, value) },
				ipcRenderer: {
					invoke(...args) { onIpc(...args); return Promise.resolve(true); },
					postMessage: onIpc, send: onIpc, on() {}, removeListener() {},
				},
			};
		},
	});
	return {
		bridge: exposed.get('soundscaperDesktop'),
		framescaperBridge: exposed.get('framescaperDesktop'),
		dispatch: (event) => { for (const listener of messageListeners) listener(event); },
		window: mainWindow,
	};
}

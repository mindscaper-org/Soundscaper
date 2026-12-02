/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { bundledAudioCodecSpec } from '../desktop/bundled-audio-codec-helper-configuration.ts';

import {
	createBundledAudioCodecElectronSpawn,
} from '../desktop/bundled-audio-codec-electron-spawn.mjs';

const configuration = Object.freeze({
	contractVersion: 1, target: 'linux-x64', codec: 'flac',
	runtimeRoot: '/app/desktop/project-library-runtime',
	moduleBytes: 10_000, moduleSha256: 'a'.repeat(64),
	dependencies: Object.freeze(bundledAudioCodecSpec('flac').dependencies.map(path => Object.freeze({
		path, byteLength: 1_000, sha256: 'c'.repeat(64),
	}))),
	wasmBytes: 153_044, wasmSha256: 'b'.repeat(64),
});

test('Electron adapter forks only the fixed bundled helper with exact configuration', () => {
	const calls = [];
	const subscriptions = [];
	const child = {
		postMessage(message) { calls.push(['post', message]); },
		on(event, listener) { subscriptions.push([event, listener]); },
		off(event, listener) { calls.push(['off', event, listener]); },
		kill() { calls.push(['kill']); },
	};
	const spawn = createBundledAudioCodecElectronSpawn({
		helperPath: '/app/desktop/project-library-runtime/desktop/bundled-audio-codec-helper-process.js',
		fork(path, arguments_, options) {
			calls.push(['fork', path, arguments_, options]);
			return child;
		},
	});
	const substituted = configuration.dependencies.map((entry, index) => index ? entry : { ...entry, path: 'desktop/unlisted.js' });
	assert.throws(() => spawn({ ...configuration, dependencies: substituted }), /dependency/u);
	assert.deepEqual(calls, []);
	const wrapped = spawn(configuration);
	assert.deepEqual(calls[0], [
		'fork', '/app/desktop/project-library-runtime/desktop/bundled-audio-codec-helper-process.js',
		[`--bundled-audio-codec-config=${JSON.stringify(configuration)}`],
		{ serviceName: 'soundscaper-bundled-audio-codec-helper' },
	]);
	wrapped.postMessage({ type: 'job' });
	const removeMessage = wrapped.onMessage(() => undefined);
	const removeExit = wrapped.onExit(() => undefined);
	assert.deepEqual(subscriptions.map(([event]) => event), ['message', 'exit']);
	removeMessage();
	removeExit();
	wrapped.kill();
	assert.equal(calls.some(([kind]) => kind === 'kill'), true);
});

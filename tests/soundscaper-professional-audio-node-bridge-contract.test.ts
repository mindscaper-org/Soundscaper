/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { createTestTempDirectory } from './helpers/test-temp-directory.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const execute = promisify(execFile);
const nodeHeaders = '/usr/include/node';
const nativeRoot = resolve(import.meta.dirname, '../native/soundscaper-professional-host');

interface AudioTransferResult {
	status: string;
	framesTransferred: number;
	lostFrames: number;
	totalLostFrames: number;
}

interface AudioAddon {
	openAudioDevice(request: unknown): { status: string; session: object };
	readAudioDevice(session: object, frames: number, channels: readonly Float32Array[]): AudioTransferResult;
	writeAudioDevice(session: object, frames: number, channels: readonly Float32Array[]): AudioTransferResult;
	closeAudioDevice(session: object): boolean;
}

test('the professional Node audio bridge preserves exact inputs and multichannel transfer', {
	skip: process.platform !== 'linux' || !existsSync(join(nodeHeaders, 'node_api.h')),
}, async context => {
	const scratch = await createTestTempDirectory(context, 'soundscaper-audio-native-contract-');
	const binary = join(scratch, 'professional-audio-fixture.node');
	await execute('c++', ['-std=c++20', '-shared', '-fPIC', '-DNAPI_VERSION=8', '-I', nodeHeaders,
		'-I', join(nativeRoot, 'src'), join(nativeRoot, 'src/node_api_bridge.cpp'),
		join(nativeRoot, 'src/os_audio_codec_unavailable.cpp'), join(nativeRoot, 'tests/professional_audio_node_fixture.cpp'), '-o', binary]);
	const addon = createRequire(import.meta.url)(binary) as AudioAddon;
	const request = {
		candidates: [{ backend: 'alsa', deviceHandle: 'test-device' }],
		direction: 2, exclusive: 0, sampleRate: 48_000, periodFrames: 8, channelCount: 6,
	};
	await context.test('refuses truncated numeric audio geometry', () => {
		for (const changes of [{ sampleRate: 48_000.5 }, { direction: 2.5 }, { exclusive: 2 ** 32 }, { channelCount: -1 }]) {
			assert.throws(() => addon.openAudioDevice({ ...request, ...changes }), /audio request is malformed/u);
		}
	});
	await context.test('refuses a device handle that C would truncate', () => {
		assert.throws(() => addon.openAudioDevice({
			...request, candidates: [{ backend: 'alsa', deviceHandle: 'test-device\u0000elsewhere' }],
		}), /audio candidate is malformed/u);
	});
	await context.test('routes six independent PCM input and output planes in a sustained session', () => {
		const opened = addon.openAudioDevice(request);
		assert.equal(opened.status, 'ok');
		const channels = createFixtureArray(request.channelCount, () => new Float32Array(request.periodFrames));
		try {
			for (let block = 0; block < 16; block += 1) {
				assert.equal(addon.readAudioDevice(opened.session, request.periodFrames, channels).framesTransferred, request.periodFrames);
				for (const [channel, plane] of channels.entries()) assert.equal(plane[7], (channel + 7) / 32);
				assert.equal(addon.writeAudioDevice(opened.session, request.periodFrames, channels).status, 'ok');
			}
		} finally { assert.equal(addon.closeAudioDevice(opened.session), true); }
	});
	await context.test('returns the exact short capture and reserves device-unavailable for terminal loss', () => {
		const opened = addon.openAudioDevice({ ...request, direction: 0,
			candidates: [{ backend: 'alsa', deviceHandle: 'short-transfer' }] });
		assert.equal(opened.status, 'ok');
		const channels = createFixtureArray(request.channelCount, () => new Float32Array(request.periodFrames).fill(0.75));
		try {
			assert.deepEqual(addon.readAudioDevice(opened.session, request.periodFrames, channels), {
				status: 'ok', framesTransferred: 7, lostFrames: 1, totalLostFrames: 1,
			});
			for (const [channel, plane] of channels.entries()) {
				assert.deepEqual([...plane], [...createFixtureArray(7, (frame) => (channel + frame) / 32), 0.75]);
				plane.fill(0.75);
			}
			assert.deepEqual(addon.readAudioDevice(opened.session, request.periodFrames, channels), {
				status: 'device-unavailable', framesTransferred: 0, lostFrames: 0, totalLostFrames: 1,
			});
			assert.ok(channels.every(plane => plane.every(sample => sample === 0.75)));
		} finally { assert.equal(addon.closeAudioDevice(opened.session), true); }
	});
	await context.test('returns the exact short playback count', () => {
		const opened = addon.openAudioDevice({ ...request, direction: 1,
			candidates: [{ backend: 'alsa', deviceHandle: 'short-transfer' }] });
		assert.equal(opened.status, 'ok');
		const channels = Array.from({ length: request.channelCount }, (_, channel) =>
			createFixtureSamples(request.periodFrames, (frame) => (channel + frame) / 32));
		try {
			assert.deepEqual(addon.writeAudioDevice(opened.session, request.periodFrames, channels), {
				status: 'ok', framesTransferred: 7, lostFrames: 1, totalLostFrames: 1,
			});
		} finally { assert.equal(addon.closeAudioDevice(opened.session), true); }
	});
});

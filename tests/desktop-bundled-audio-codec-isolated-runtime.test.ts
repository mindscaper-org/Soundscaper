/* SPDX-License-Identifier: AGPL-3.0-only */

import { amrProfile, isAmrFormat } from '../src/common/editor/amr/amr-profile.ts';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
	loadIsolatedBundledAudioCodecRuntime,
} from '../desktop/bundled-audio-codec-isolated-runtime.ts';
import { createBundledDesktopAudioCodecRuntime } from
	'../desktop/bundled-audio-codec-runtime.ts';
import type {
	BundledAudioCodecHelperConfiguration,
	BundledAudioCodecId,
} from '../desktop/bundled-audio-codec-helper-configuration.ts';
import { bundledAudioCodecSpec } from '../desktop/bundled-audio-codec-helper-configuration.ts';
import { createIsolatedBundledAudioCodecProvider } from
	'../desktop/bundled-audio-codec-provider-catalog.ts';
import type { BundledAudioCodecOperationRunner } from '../desktop/bundled-audio-codec-operation-runner.ts';
import type { DesktopAudioCodecProviderRuntime } from '../desktop/desktop-audio-codec-broker.ts';
import type { DesktopAudioCodecFormat, DesktopAudioCodecRequest } from '../desktop/desktop-audio-codec-operation-contract.ts';
import type { DesktopCodecOperation } from '../src/common/editor/desktop-codec-coordinator.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const IDS = Object.freeze(['ac3', 'amr', 'flac', 'lame', 'mpg123', 'opus', 'twolame', 'vorbis', 'wavpack', 'wma'] as const);

const configurations = Object.freeze(Object.fromEntries(IDS.map((codec) => [codec, Object.freeze({
	contractVersion: 1 as const, target: 'linux-x64' as const, codec,
	runtimeRoot: '/app/desktop/project-library-runtime', moduleBytes: 1_000,
	moduleSha256: codec.padEnd(64, 'a').slice(0, 64).replace(/[^a-f0-9]/gu, 'a'),
	dependencies: Object.freeze(bundledAudioCodecSpec(codec).dependencies.map((path) => Object.freeze({
		path, byteLength: 500, sha256: 'c'.repeat(64),
	}))),
	wasmBytes: 10_000, wasmSha256: codec.padEnd(64, 'b').slice(0, 64).replace(/[^a-f0-9]/gu, 'b'),
})])) as Record<BundledAudioCodecId, BundledAudioCodecHelperConfiguration>);

function configuration(codec: BundledAudioCodecId) { return configurations[codec]; }

function request(format: DesktopAudioCodecFormat, operation: 'audio-decode' | 'audio-encode') {
	if (operation === 'audio-decode') return Object.freeze({
		operation, format, input: Uint8Array.of(1), sampleRate: null, channelCount: null,
		settings: Object.freeze({ sampleFormat: 'f32le' as const }), maximumOutputBytes: 1_024,
	}) as DesktopAudioCodecRequest;
	const amr = isAmrFormat(format) ? amrProfile(format) : null;
	const settings = amr ? { bitrateKbps: amr.defaultBitrate } : format === 'flac' ? { compressionLevel: 5, bitDepth: 24 as const }
		: format === 'ogg-vorbis' ? { quality: 5 }
			: format === 'wavpack' ? { compressionLevel: 2 }
				: { bitrateKbps: format === 'opus' ? 128 : 192 };
	return Object.freeze({
		operation, format, input: new Uint8Array(8), sampleRate: amr?.sampleRates[0] ?? 48_000, channelCount: amr ? 1 : 2,
		settings: Object.freeze(settings), maximumOutputBytes: 1_024,
	}) as DesktopAudioCodecRequest;
}

function operation(format: Exclude<DesktopAudioCodecFormat, 'he-aac-m4a'>, direction: 'decode' | 'encode') {
	const tuples = {
		ac3: ['ac3', 'ac3', 'f32'],
		'amr-nb': ['amr', 'amr-nb', 'f32'],
		'amr-wb': ['amr', 'amr-wb', 'f32'],
		flac: ['flac', 'flac', direction === 'encode' ? 's24' : 'f32'],
		mp3: ['mp3', 'mp3', direction === 'encode' ? 'f32p' : 'f32'],
		'ogg-vorbis': ['ogg', 'vorbis', 'f32p'],
		opus: ['ogg', 'opus', 'f32p'],
		wavpack: ['wavpack', 'wavpack', 'f32'],
		mp2: ['mp2', 'mp2', direction === 'encode' ? 'f32p' : 'f32'],
		wma: ['asf', 'wma', 'f32p'],
		'aac-m4a': ['m4a', 'aac', 'f32p'],
	} as const;
	const tuple = tuples[format];
	const amr = isAmrFormat(format) ? amrProfile(format) : null;
	return Object.freeze({
		direction, mediaKind: 'audio' as const, container: tuple[0], codec: tuple[1],
		profile: format === 'aac-m4a' ? 'lc' : null, sampleFormat: tuple[2], pixelFormat: null,
		sampleRate: direction === 'encode' ? amr?.sampleRates[0] ?? 48_000 : null,
		channelCount: direction === 'encode' ? amr ? 1 : 2 : null, width: null, height: null,
	}) satisfies DesktopCodecOperation;
}

test('in-process and isolated composites share identity until admitted children differ', async () => {
	const direct = createBundledDesktopAudioCodecRuntime({
		target: 'linux-x64',
		runtimes: IDS.map((codec) => Object.freeze({
			provider: createIsolatedBundledAudioCodecProvider(codec, 'linux-x64'),
			execute: async () => Object.freeze({
				status: 'failed' as const, reason: 'unavailable' as const, detail: 'unused',
			}),
		})),
	});
	const load = (omitted: BundledAudioCodecId | null) => loadIsolatedBundledAudioCodecRuntime({
		target: 'linux-x64', scratchRoot: '/scratch',
		verifyPayload: async (codec) => configuration(codec),
		spawn: () => assert.fail('injected runner owns canaries'),
		createRunner: () => Object.freeze({
			async canary(codec: BundledAudioCodecId) { return codec !== omitted; },
			async preflight() { return Object.freeze({ disposition: 'supported' as const, reason: null }); },
			async execute() {
				return Object.freeze({ status: 'failed' as const,
					reason: 'unavailable' as const, detail: 'unused' });
			},
		}),
	});
	const isolated = await load(null);
	assert.ok(isolated);
	assert.deepEqual(providerIdentity(isolated.provider), providerIdentity(direct.provider));
	const missing = await load('vorbis');
	assert.ok(missing);
	assert.notDeepEqual(providerIdentity(missing.provider), providerIdentity(direct.provider));
});

test('isolated runtime verifies all reviewed identities and routes every exact tuple to its proxy', async () => {
	const verified: BundledAudioCodecId[] = [];
	const canaries: BundledAudioCodecId[] = [];
	const preflights: BundledAudioCodecId[] = [];
	const executions: BundledAudioCodecId[] = [];
	const runner: BundledAudioCodecOperationRunner = Object.freeze({
		async canary(codec: BundledAudioCodecId) {
			canaries.push(codec);
			verified.push(codec);
			return true;
		},
		async preflight(codec: BundledAudioCodecId) {
			preflights.push(codec);
			return Object.freeze({ disposition: 'supported', reason: null });
		},
		async execute(codec: BundledAudioCodecId) {
			executions.push(codec);
			return Object.freeze({ status: 'executed', output: Uint8Array.of(1) });
		},
	});
	const runtime = await loadIsolatedBundledAudioCodecRuntime({
		target: 'linux-x64', scratchRoot: '/scratch',
		verifyPayload: async (codec) => { verified.push(codec); return configuration(codec); },
		spawn: () => assert.fail('injected runner must own execution'),
		createRunner: () => runner,
	});
	assert.ok(runtime);
	assert.deepEqual(verified.sort(), [...IDS].sort());
	assert.deepEqual(canaries, [...IDS]);
	const cases = Object.freeze([
		['ac3', 'decode', 'ac3'], ['ac3', 'encode', 'ac3'],
		['amr-nb', 'decode', 'amr'], ['amr-nb', 'encode', 'amr'],
		['amr-wb', 'decode', 'amr'], ['amr-wb', 'encode', 'amr'],
		['flac', 'decode', 'flac'], ['flac', 'encode', 'flac'],
		['mp3', 'decode', 'mpg123'], ['mp3', 'encode', 'lame'],
		['mp2', 'decode', 'mpg123'], ['mp2', 'encode', 'twolame'],
		['ogg-vorbis', 'decode', 'vorbis'], ['ogg-vorbis', 'encode', 'vorbis'],
		['opus', 'decode', 'opus'], ['opus', 'encode', 'opus'],
		['wavpack', 'decode', 'wavpack'], ['wavpack', 'encode', 'wavpack'],
		['wma', 'decode', 'wma'], ['wma', 'encode', 'wma'],
	] as const);
	for (const [format, direction, expected] of cases) {
		const codecRequest = request(format, direction === 'decode' ? 'audio-decode' : 'audio-encode');
		const codecOperation = operation(format, direction);
		const selected: DesktopAudioCodecProviderRuntime | null | undefined
			= await runtime.selectRequestRuntime?.(codecRequest, { operation: codecOperation });
		assert.ok(selected, `${format} ${direction}`);
		assert.match(selected.provider.id, new RegExp(expected, 'u'));
		assert.deepEqual(await selected.preflightRequest?.(codecRequest, { operation: codecOperation }), {
			disposition: 'supported', reason: null,
		});
		await selected.execute(codecRequest, { operation: codecOperation });
	}
	assert.deepEqual(preflights, cases.map((entry) => entry[2]));
	assert.deepEqual(executions, cases.map((entry) => entry[2]));
	assert.equal(await runtime.selectRequestRuntime?.(
		request('aac-m4a', 'audio-decode'), { operation: operation('aac-m4a', 'decode') },
	), null);
});

function providerIdentity(provider: DesktopAudioCodecProviderRuntime['provider']) {
	return Object.freeze({ kind: provider.kind, id: provider.id,
		implementation: provider.implementation, version: provider.version,
		capabilityGeneration: provider.capabilityGeneration });
}

test('startup canaries admit every codec in batches of at most four', async () => {
	const started: BundledAudioCodecId[] = [];
	const releases = new Map<BundledAudioCodecId, (available: boolean) => void>();
	let active = 0;
	let maximumActive = 0;
	const runner: BundledAudioCodecOperationRunner = Object.freeze({
		async canary(codec: BundledAudioCodecId) {
			started.push(codec);
			active += 1;
			maximumActive = Math.max(maximumActive, active);
			const available = await new Promise<boolean>((resolvePromise) => {
				releases.set(codec, resolvePromise);
			});
			active -= 1;
			return available;
		},
		async preflight() { return Object.freeze({ disposition: 'supported', reason: null }); },
		async execute() { return Object.freeze({ status: 'failed', reason: 'unavailable', detail: 'unused' }); },
	});
	const loading = loadIsolatedBundledAudioCodecRuntime({
		target: 'linux-x64', scratchRoot: '/scratch', verifyPayload: async (codec) => configuration(codec),
		spawn: () => assert.fail('injected runner owns canaries'), createRunner: () => runner,
	});
	for (let offset = 0; offset < IDS.length; offset += 4) {
		await new Promise((resolvePromise) => setImmediate(resolvePromise));
		assert.deepEqual(started, IDS.slice(0, offset + 4));
		for (const codec of IDS.slice(offset, offset + 4)) releases.get(codec)?.(true);
	}
	assert.ok(await loading);
	assert.equal(maximumActive, 4);
});

test('identity failures omit only the affected codec and no loader module enters main', async () => {
	const verifyPayload = async (codec: BundledAudioCodecId) => {
		if (codec === 'vorbis') throw new Error('missing');
		return configuration(codec);
	};
	const runtime = await loadIsolatedBundledAudioCodecRuntime({
		target: 'linux-x64', scratchRoot: '/scratch',
		verifyPayload,
		spawn: () => assert.fail('unused'),
		createRunner: () => Object.freeze({
			async canary(codec: BundledAudioCodecId) {
				try { await verifyPayload(codec); return true; }
				catch { return false; }
			},
			async preflight() { return Object.freeze({ disposition: 'supported', reason: null }); },
			async execute() { return Object.freeze({ status: 'failed', reason: 'unavailable', detail: 'unused' }); },
		}),
	});
	assert.ok(runtime);
	assert.equal(await runtime.selectRequestRuntime?.(
		request('ogg-vorbis', 'audio-decode'), { operation: operation('ogg-vorbis', 'decode') },
	), null);
	assert.ok(await runtime.selectRequestRuntime?.(
		request('flac', 'audio-decode'), { operation: operation('flac', 'decode') },
	));

	const source = await readFile(resolve(ROOT, 'desktop/bundled-audio-codec-isolated-runtime.ts'), 'utf8');
	for (const codec of ['ac3', 'amr', 'flac', 'lame', 'mpg123', 'opus', 'twolame', 'vorbis', 'wavpack']) {
		assert.doesNotMatch(source, new RegExp(`bundled-${codec}-audio-codec-runtime`, 'u'));
		assert.doesNotMatch(source, new RegExp(`loadBundled.*${codec}`, 'iu'));
	}
});

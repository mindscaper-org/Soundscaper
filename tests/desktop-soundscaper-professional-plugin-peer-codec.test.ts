/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { createNativePluginScanJobRunner } from '../desktop/native-helper-scan-job.js';
import { pluginObservationFromScanEntry } from '../desktop/plugin-registry.ts';
import { validateHelperPluginScanResult } from '../desktop/plugin-scan-results.ts';
import {
	admitProfessionalPluginScanDescriptions, BinaryReader, BinaryWriter, professionalPluginPeerResponse,
	readProfessionalPluginDescription,
} from '../desktop/soundscaper-professional-plugin-peer-codec.ts';

function nativeDescription(format: string, vendor: string, version: string, classification: number, {
	stableId = 'test.effect', inputs = 2, outputs = 2,
} = {}): BinaryReader {
	const fields = [format, stableId, 'Test effect', vendor, version].map(value => {
		const bytes = Buffer.from(value);
		const length = Buffer.alloc(4);
		length.writeUInt32LE(bytes.length);
		return Buffer.concat([length, bytes]);
	});
	const topology = Buffer.alloc(16);
	topology.writeUInt32LE(inputs, 0);
	topology.writeUInt32LE(outputs, 4);
	topology.writeUInt32LE(classification, 8);
	return new BinaryReader(Buffer.concat([...fields, topology]));
}

test('the professional peer admits plug-ins that omit optional vendor and version fields', () => {
	const reader = nativeDescription('clap', '', '', 0);
	const descriptor = readProfessionalPluginDescription(reader, 'clap');
	reader.done();
	assert.equal(descriptor.stableId, 'test.effect');
	assert.equal(descriptor.vendor, '—');
	assert.equal(descriptor.version, '—');
});

test('professional peer descriptions retain the requested plug-in format', () => {
	assert.throws(() => readProfessionalPluginDescription(nativeDescription('vst3', 'Vendor', '1', 0), 'clap'), /format/u);
});

test('professional peer descriptions refuse unrecognized classifications', () => {
	assert.throws(() => readProfessionalPluginDescription(nativeDescription('clap', 'Vendor', '1', 2), 'clap'), /classification/u);
});

test('a refused CLAP descriptor does not become compatible or invalidate its runnable neighbor', async () => {
	const refusedReader = nativeDescription('clap', 'Vendor', '1', 0, {
		stableId: 'refused', inputs: 0, outputs: 0,
	});
	const instrumentReader = nativeDescription('clap', 'Vendor', '1', 1, {
		stableId: 'instrument', inputs: 0, outputs: 2,
	});
	const refused = readProfessionalPluginDescription(refusedReader, 'clap');
	const instrument = readProfessionalPluginDescription(instrumentReader, 'clap');
	refusedReader.done();
	instrumentReader.done();
	const anotherRefused = { ...refused, stableId: 'refused-again' };
	const run = createNativePluginScanJobRunner({
		platform: 'linux', addonPath: '/unused', addonSha256: 'f'.repeat(64),
		loadAddon: async () => ({
			describe: () => ({ pluginFormats: ['clap'] }),
			listPluginCandidates: () => ['/fixtures/mixed.clap'],
			inspectPluginCandidate: () => admitProfessionalPluginScanDescriptions([refused, instrument, anotherRefused]),
		}),
		hashFile: async () => ({ byteLength: 100, sha256: 'a'.repeat(64), identity: { dev: 1, ino: 2 } }),
	});
	const result = validateHelperPluginScanResult(await run({
		grant: { format: 'clap', rootPath: '/fixtures' },
		resourcePolicy: { maximumInputBytes: 100, maximumJobDurationMs: 1_000, maximumRssBytes: 64 * 1024 ** 2 },
		onProgress: () => undefined,
	}).completion);
	assert.deepEqual(result.entries.map(({ compatibility, realtime, offline, channelSupport }) => (
		{ compatibility, realtime, offline, channelSupport }
	)), [
		{ compatibility: 'compatible', realtime: true, offline: true, channelSupport: [{ inputs: 0, outputs: 2 }] },
		{ compatibility: 'unsupported-format', realtime: false, offline: false, channelSupport: [] },
	]);
});

test('a successful VST3 moduleinfo scan keeps both effects with unobserved bus geometry', async () => {
	const format = 'vst3';
	const modulePath = '/fixtures/moduleinfo.vst3';
	const refusedPath = '/fixtures/refused.vst3';
	const identity = { dev: 1, ino: 2 };
	const readers = [
		nativeDescription(format, 'Vendor', '1', 0, { stableId: 'balance', inputs: 0, outputs: 0 }),
		nativeDescription(format, 'Vendor', '1', 0, { stableId: 'filter', inputs: 0, outputs: 0 }),
		nativeDescription(format, 'Vendor', '1', 0, { stableId: 'no-audio-output', inputs: 2, outputs: 0 }),
	];
	const descriptors = readers.map(reader => readProfessionalPluginDescription(reader, format));
	for (const reader of readers) reader.done();
	const refusal = new BinaryWriter();
	refusal.byte(2); refusal.byte(1); refusal.unsigned32(4); refusal.text('VST3 scan refused.');
	const run = createNativePluginScanJobRunner({
		platform: 'linux', addonPath: '/unused', addonSha256: 'f'.repeat(64),
		loadAddon: async () => ({
			describe: () => ({ pluginFormats: [format] }),
			listPluginCandidates: () => [modulePath, refusedPath],
			inspectPluginCandidate: (path: string) => path === modulePath
				? admitProfessionalPluginScanDescriptions(descriptors)
				: professionalPluginPeerResponse(refusal.value(), 1),
		}),
		hashFile: async (path: string) => ({
			byteLength: 100, sha256: (path === modulePath ? 'a' : 'b').repeat(64), identity,
		}),
	});
	const result = validateHelperPluginScanResult(await run({
		grant: { format, rootPath: '/fixtures' },
		resourcePolicy: { maximumInputBytes: 200, maximumJobDurationMs: 1_000, maximumRssBytes: 64 * 1024 ** 2 },
		onProgress: () => undefined,
	}).completion);
	assert.deepEqual(result.entries.map(({ stableId, compatibility }) => ({ stableId, compatibility })), [
		{ stableId: 'balance', compatibility: 'compatible' },
		{ stableId: 'filter', compatibility: 'compatible' },
		{ stableId: `unreadable:${'a'.repeat(64)}`, compatibility: 'unsupported-format' },
		{ stableId: `unreadable:${'b'.repeat(64)}`, compatibility: 'malformed' },
	]);
	for (const entry of result.entries.slice(0, 2)) {
		const observation = pluginObservationFromScanEntry(entry, { format, platform: 'linux', architecture: 'x64', identity });
		assert.deepEqual(observation.topologies, [{ inputChannels: 0, outputChannels: 0 }]);
		assert.equal(observation.realtimeSupported, true);
		assert.equal(observation.offlineSupported, true);
	}
	assert.throws(() => readProfessionalPluginDescription(
		nativeDescription(format, 'Vendor', '1', 0, { inputs: 0, outputs: 0 }), format, true,
	), /without audio outputs/u);
});

test('opening a plug-in refuses a scan-only descriptor without audio outputs', () => {
	assert.throws(() => readProfessionalPluginDescription(
		nativeDescription('clap', 'Vendor', '1', 0, { outputs: 0 }), 'clap', true,
	), /without audio outputs/u);
});

test('a professional peer response uses one complete inner payload', () => {
	const operation = 3;
	const valid = Buffer.from([2, operation, 0, 0, 0, 0, 1, 0, 0, 0, 42]);
	const reader = professionalPluginPeerResponse(valid, operation);
	assert.equal(reader.byte(), 42);
	reader.done();
	assert.throws(() => professionalPluginPeerResponse(Buffer.concat([valid, Buffer.of(0)]), operation), /trailing bytes/u);
});

test('professional peer PCM reads preserve Float32 bits in output subviews', () => {
	const samples = Buffer.from('2301807f00000080', 'hex');
	const output = Uint32Array.of(0xab, 0, 0, 0xcd);
	const reader = new BinaryReader(samples);
	reader.floats(new Float32Array(output.buffer).subarray(1, 3));
	reader.done();
	assert.deepEqual([...output], [0xab, 0x7f800123, 0x80000000, 0xcd]);
});

test('truncated peer scalars and planes leave the unread bytes and output intact', () => {
	const reader = new BinaryReader(Uint8Array.of(1, 2, 3));
	const output = Float32Array.of(-0);
	assert.throws(() => reader.unsigned32(), /response ended early/u);
	assert.throws(() => reader.number(), /response ended early/u);
	assert.throws(() => reader.floats(output), /response ended early/u);
	assert.deepEqual(output, Float32Array.of(-0));
	assert.deepEqual([reader.byte(), reader.byte(), reader.byte()], [1, 2, 3]);
	assert.throws(() => reader.byte(), /response ended early/u);
	reader.done();
});

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { AtomicSaveManager, SaveTargetStore } from '../desktop/save-targets.js';
import { createDesktopSd2Files } from '../desktop/desktop-sd2-files.ts';
import { appleDoubleSd2Resource, parseSd2Resource } from '../desktop/sd2-resource.ts';
import { acceptsFile, validateFileChoice, validateSaveChoice } from '../desktop/validation.js';
import { exportDialogAudioHeaderOptions } from '../src/common/editor/ui/export-dialog-format-options.ts';
import { sd2ExportTransportSettings } from '../src/common/editor/controller/export/internal/direct/direct-sd2-export.ts';
import { encodeWav } from '../src/common/editor/wav.js';

/** Independent classic resource map with three STR resources keyed by ID. */
function resourceFork(): Buffer {
	const dataOffset = 256;
	const items = [[1002, '2'], [1000, '3'], [1001, '48000.000000']] as const;
	const records = items.map(([, value]) => Buffer.from([value.length, ...Buffer.from(value)]));
	const mapOffset = dataOffset + records.reduce((sum, record) => sum + 4 + record.length, 0);
	const mapLength = 28 + 2 + 8 + items.length * 12;
	const fork = Buffer.alloc(mapOffset + mapLength);
	for (const [index, value] of [dataOffset, mapOffset, mapOffset - dataOffset, mapLength].entries()) fork.writeUInt32BE(value, index * 4);
	fork.copy(fork, mapOffset, 0, 16);
	fork.writeUInt16BE(28, mapOffset + 24);
	fork.writeUInt16BE(mapLength, mapOffset + 26);
	fork.write('STR ', mapOffset + 30);
	fork.writeUInt16BE(2, mapOffset + 34);
	fork.writeUInt16BE(10, mapOffset + 36);
	let position = dataOffset;
	for (const [index, [id]] of items.entries()) {
		const reference = mapOffset + 38 + index * 12;
		fork.writeUInt16BE(id, reference);
		fork.writeUInt16BE(0xffff, reference + 2);
		fork.writeUInt32BE(position - dataOffset, reference + 4);
		const record = records[index]!;
		fork.writeUInt32BE(record.length, position);
		record.copy(fork, position + 4);
		position += 4 + record.length;
	}
	return fork;
}

test('reads SD2 geometry from resource IDs in raw forks and AppleDouble entries', () => {
	const resource = resourceFork();
	const expected = { sampleRate: 48_000, channelCount: 2, sampleBytes: 3 };
	assert.deepEqual(parseSd2Resource(resource), expected);
	const sidecar = Buffer.alloc(96 + resource.length);
	sidecar.writeUInt32BE(0x00051607, 0);
	sidecar.writeUInt32BE(0x00020000, 4);
	sidecar.writeUInt16BE(1, 24);
	sidecar.writeUInt32BE(2, 26);
	sidecar.writeUInt32BE(96, 30);
	sidecar.writeUInt32BE(resource.length, 34);
	resource.copy(sidecar, 96);
	assert.deepEqual(parseSd2Resource(sidecar), expected);
	assert.deepEqual(parseSd2Resource(appleDoubleSd2Resource(resource)), expected);
	assert.throws(() => parseSd2Resource(sidecar.subarray(0, -1)), /resource fork/iu);
	resource.writeUInt32BE(0xff_ffff, resource.readUInt32BE(4) + 42);
	assert.throws(() => parseSd2Resource(resource), /resource fork/iu);
});

test('native pickers and the desktop export header admit SD2', () => {
	for (const purpose of ['project', 'media', 'audio', 'audio-video']) {
		assert.ok(acceptsFile(purpose, 'session.SD2'));
		assert.ok(validateFileChoice({ purpose }).extensions.includes('sd2'));
	}
	assert.equal(acceptsFile('audio', '._session.sd2'), false);
	assert.equal(validateSaveChoice({ purpose: 'audio-sd2', suggestedName: 'mix' }).suggestedName, 'mix.sd2');
	assert.ok(exportDialogAudioHeaderOptions({}, true).some(option => option.value === 'sd2'));
	assert.ok(!exportDialogAudioHeaderOptions({}, false).some(option => option.value === 'sd2'));
});

test('SD2 transport admits a desktop mix with an owned destination picker', () => {
	const request = { format: 'sd2', mode: 'mix', sampleFormat: 'int16', sampleRate: 44_100, dither: 'triangular' };
	assert.deepEqual(sd2ExportTransportSettings(request, true), {
		...request, format: 'wav', bitDepth: 16, floatingPoint: false, metadata: {},
	});
	assert.throws(() => sd2ExportTransportSettings(request, false), /desktop save dialog/iu);
	assert.throws(() => sd2ExportTransportSettings({ ...request, saveTarget: {} }, true), /desktop save dialog/iu);
	assert.throws(() => sd2ExportTransportSettings({ ...request, mode: 'stems' }, true), /single PCM mix/iu);
	assert.throws(() => sd2ExportTransportSettings({ ...request, sampleFormat: 'float32' }, true), /16-bit or 24-bit/iu);
});

const executable = process.env.SOUNDSCAPER_TEST_SNDFILE_TOOL;
test('native export and import preserve PCM and publish the resource fork together', { skip: !executable }, async () => {
	assert(executable);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-sd2-test-'));
	const owner = {};
	const targets = new SaveTargetStore();
	const saves = new AtomicSaveManager({ targets });
	try {
		const service = createDesktopSd2Files({ scratchRoot: root, getExecutable: async () => executable });
		const channels = [Float32Array.of(0, 0.5, -1), Float32Array.of(-0.25, 0, 0.125)];
		const wav = encodeWav(channels, { sampleRate: 48_000, bitDepth: 24, dither: 'none' });
		assert(wav instanceof Uint8Array);
		const target = join(root, 'mix.SD2');
		const { id: targetId } = targets.registerPath(target, { owner, purpose: 'audio-pcm-mix',
			publish: (staged: string) => service.publish(staged, target, () => undefined) });
		const { writeId } = await saves.begin({ owner, targetId, size: wav.byteLength });
		await saves.writeChunk({ owner, writeId, offset: 0, bytes: wav });
		await saves.finish(writeId, { owner });
		assert.deepEqual(await readFile(target), Buffer.from('000000e00000400000000000800000100000', 'hex'));
		if (process.platform !== 'darwin') {
			const sidecar = await readFile(join(root, '._mix.SD2'));
			assert.equal(sidecar.readUInt32BE(0), 0x00051607);
			assert.deepEqual(parseSd2Resource(sidecar), { sampleRate: 48_000, channelCount: 2, sampleBytes: 3 });
			await assert.rejects(service.assertTarget(target), { code: 'SD2_DESTINATION_EXISTS' });
			assert.deepEqual((await readdir(root)).sort(), ['._mix.SD2', 'mix.SD2']);
		}
		const imported = await service.import(target, () => undefined);
		try {
			assert.equal(imported.displayName, basename(target));
			const decoded = await readFile(imported.path);
			assert.equal(decoded.readUInt32LE(24), 48_000);
			assert.equal(decoded.readUInt16LE(22), 2);
			assert.equal(decoded.readUInt16LE(34), 24);
			assert.deepEqual(decoded.subarray(-18), Buffer.from('0000000000e0000040000000000080000010', 'hex'));
		} finally { await imported.dispose(); }
		const forkless = join(root, 'broken.sd2');
		await writeFile(forkless, Buffer.alloc(6));
		await assert.rejects(service.import(forkless, () => undefined), /resource fork/iu);
	} finally {
		await saves.dispose();
		await rm(root, { recursive: true, force: true });
	}
});

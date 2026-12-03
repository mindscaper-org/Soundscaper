/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { normalizeEditorExportSettings } from '../src/common/editor/controller/export/export-settings.ts';
import { createExportPlan } from '../src/common/editor/export.js';
import { normalizeMediaExportSettings } from '../src/common/editor/media-export.js';
import { createCurrentAudioEditorProject } from '../src/common/editor/project-current.ts';
import { inspectWavBlobPcm } from '../src/common/editor/wav-import.js';
import { createWavHeader, createWavStreamEncoder, encodeWav } from '../src/common/editor/wav.js';

const SAMPLES = Float32Array.of(-1, 0, 1);

for (const { sampleFormat, bitDepth, floatingPoint, data } of [
	{ sampleFormat: 'uint8', bitDepth: 8, floatingPoint: false, data: [0, 128, 255] },
	{ sampleFormat: 'int32', bitDepth: 32, floatingPoint: false, data: [0, 0, 0, 128, 0, 0, 0, 0, 255, 255, 255, 127] },
	{ sampleFormat: 'float64', bitDepth: 64, floatingPoint: true, data: [
		0, 0, 0, 0, 0, 0, 240, 191, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 240, 63,
	] },
] as const) {
	test(`WAV plans and writes exact ${sampleFormat} samples`, async () => {
		const project = createCurrentAudioEditorProject({ id: 'samples', sampleRate: 48_000, masterChannels: 1 });
		const request = { format: 'wav', bitDepth, floatingPoint, dither: 'none', range: { startFrame: 0, endFrame: 3 } };
		const settings = normalizeEditorExportSettings(request, 48_000);
		assert.equal(settings.sampleFormat, sampleFormat);
		assert.equal(normalizeMediaExportSettings('wav', request).sampleFormat, sampleFormat);
		const plan = createExportPlan(project, settings);
		assert.equal(plan.encoding.sampleFormat, sampleFormat);
		assert.equal(plan.encoding.bitDepth, bitDepth);
		assert.equal(plan.encoding.floatingPoint, floatingPoint);

		const writerOptions = { bitDepth, float: floatingPoint, dither: 'none' as const };
		const encoded = encodeWav([SAMPLES], writerOptions);
		assert.equal(plan.outputFileBytesPerRender, encoded.byteLength);
		const reopened = await inspectWavBlobPcm(new Blob([new Uint8Array(encoded)]));
		assert.equal(reopened?.sampleFormat, sampleFormat);
		assert.equal(reopened?.frameCount, 3);
		assert.deepEqual([...encoded.subarray(reopened.dataOffset, reopened.dataOffset + reopened.dataByteLength)], data);
		if (bitDepth === 8) assert.equal(encoded[reopened.dataOffset + reopened.dataByteLength], 0);
		if (floatingPoint) {
			const factOffset = reopened.dataOffset - 20;
			assert.equal(Buffer.from(encoded.subarray(factOffset, factOffset + 4)).toString('ascii'), 'fact');
			assert.equal(new DataView(encoded.buffer).getUint32(factOffset + 8, true), 3);
		}

		const chunks: Uint8Array[] = [];
		const stream = createWavStreamEncoder({ ...writerOptions, channelCount: 1, totalFrames: 3,
			collect: false, onChunk: chunk => { chunks.push(chunk); } });
		stream.write([SAMPLES.subarray(0, 1)]);
		stream.write([SAMPLES.subarray(1)]);
		stream.finalize();
		assert.deepEqual(Buffer.concat(chunks), Buffer.from(encoded));
	});
}

test('64-bit float RF64 puts large frame counts in ds64 and marks fact with its sentinel', () => {
	const totalFrames = 2 ** 32;
	const header = Buffer.from(createWavHeader({ bitDepth: 64, float: true, channelCount: 1, totalFrames }));
	assert.equal(header.toString('ascii', 0, 4), 'RF64');
	assert.equal(header.readBigUInt64LE(36), BigInt(totalFrames));
	assert.equal(header.readBigUInt64LE(28), BigInt(totalFrames) * 8n);
	const factOffset = header.length - 20;
	assert.equal(header.toString('ascii', factOffset, factOffset + 4), 'fact');
	assert.equal(header.readUInt32LE(factOffset + 8), 0xffff_ffff);
});

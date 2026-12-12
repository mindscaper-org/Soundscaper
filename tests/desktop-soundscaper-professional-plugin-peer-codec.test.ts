/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
	BinaryReader, professionalPluginPeerResponse, readProfessionalPluginDescription,
} from '../desktop/soundscaper-professional-plugin-peer-codec.ts';

function nativeDescription(format: string, vendor: string, version: string, classification: number): BinaryReader {
	const fields = [format, 'test.effect', 'Test effect', vendor, version].map(value => {
		const bytes = Buffer.from(value);
		const length = Buffer.alloc(4);
		length.writeUInt32LE(bytes.length);
		return Buffer.concat([length, bytes]);
	});
	const topology = Buffer.alloc(16);
	topology.writeUInt32LE(2, 0);
	topology.writeUInt32LE(2, 4);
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

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { streamFfmpegOutputFile, type FfmpegOutputFileSource, type FfmpegOutputSink } from '../src/common/editor/ffmpeg-output-stream.ts';
import { assertFiniteVideoKeyframeContainer, repairDoubledWebmOpusCodecDelay } from '../src/common/editor/video-keyframe-video-container.ts';
import {
	assertFiniteVideoKeyframeContainerFile, sinkForVideoKeyframeContainerEvidence, sourceForVideoKeyframeContainerEvidence,
} from '../src/common/editor/video-keyframe-video-container-stream.ts';

const EBML_ID = Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3);
const DOCTYPE = Uint8Array.of(0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d);
const WEBM_PATH = 'finite-delivery.webm';

test('finite WebM stream delivery publishes only the exact authenticated media bytes', async () => {
	const bytes = Uint8Array.from(await readFile(new URL('./browser/fixtures/corridorkey/cfr-colors.webm', import.meta.url)));
	const source = memoryFile(bytes);
	const evidence = await assertFiniteVideoKeyframeContainerFile(source, WEBM_PATH, 'webm');
	assert.equal(evidence.sha256, createHash('sha256').update(bytes).digest('hex'));
	const safeSource = sourceForVideoKeyframeContainerEvidence(source, WEBM_PATH, evidence);
	await assert.rejects(Promise.resolve(safeSource.statFile('other.webm')), /exact MEMFS path/u);
	const delivered: Uint8Array[] = [];
	let closes = 0;
	const sink: FfmpegOutputSink<string> = {
		async open(size) { assert.equal(size, bytes.length); },
		async write(chunk) { delivered.push(chunk); },
		async close() { closes++; return 'published'; },
		async abort() { delivered.length = 0; },
	};
	assert.deepEqual(await streamFfmpegOutputFile(
		safeSource, WEBM_PATH, sinkForVideoKeyframeContainerEvidence(sink, evidence), { maximumChunkBytes: 127 },
	), { output: 'published', byteLength: bytes.length, chunkCount: Math.ceil(bytes.length / 127) });
	assert.deepEqual(join(...delivered), bytes);

	const changed = bytes.slice();
	changed[changed.length - 1] = changed[changed.length - 1]! ^ 1;
	await assert.rejects(streamFfmpegOutputFile(
		sourceForVideoKeyframeContainerEvidence(memoryFile(changed), WEBM_PATH, evidence),
		WEBM_PATH, sinkForVideoKeyframeContainerEvidence(sink, evidence),
	), /bytes changed/u);
	assert.equal(closes, 1);
	assert.deepEqual(delivered, []);
});

test('streamed validation refuses unknown WebM sizes, missing media, and unsafe MP4 box extents', async () => {
	const malformed = opusWebm(6_500_000);
	const segment = Buffer.from(malformed).indexOf(Uint8Array.of(0x18, 0x53, 0x80, 0x67));
	assert.ok(segment > 0);
	const unknownSize = malformed.slice();
	unknownSize[segment + 4] = 0xff;
	const wrongDocType = malformed.slice();
	wrongDocType[8] = 0;
	const missingCluster = malformed.slice();
	const cluster = Buffer.from(missingCluster).indexOf(Uint8Array.of(0x1f, 0x43, 0xb6, 0x75));
	assert.ok(cluster > segment);
	missingCluster[cluster] = 0x1e;
	for (const bytes of [unknownSize, wrongDocType, missingCluster]) {
		await assert.rejects(assertFiniteVideoKeyframeContainerFile(memoryFile(bytes), WEBM_PATH, 'webm'), /finite WebM/u);
	}

	const header = Buffer.alloc(17);
	header.writeUInt32BE(1);
	header.write('mdat', 4);
	header.writeBigUInt64BE(17n, 8);
	const prefix = Buffer.from('000000106674797069736f6d00000000000000096d6f6f7600', 'hex');
	const mp4 = join(prefix, header);
	const accepted = await assertFiniteVideoKeyframeContainerFile(memoryFile(mp4), 'extended.mp4', 'mp4');
	assert.equal(accepted.byteLength, mp4.length);
	header.writeBigUInt64BE(BigInt(Number.MAX_SAFE_INTEGER) + 1n, 8);
	await assert.rejects(assertFiniteVideoKeyframeContainerFile(memoryFile(join(prefix, header)), 'extended.mp4', 'mp4'), /finite MP4/u);
});

function memoryFile(bytes: Uint8Array): FfmpegOutputFileSource {
	return {
		async statFile() { return { size: bytes.length }; },
		async readFileRange(_path, offset, maximumBytes) { return bytes.slice(offset, offset + maximumBytes); },
	};
}

test('repair corrects only the doubled Opus CodecDelay in the generated WebM track', () => {
	const bytes = opusWebm(13_000_000);
	const expected = opusWebm(6_500_000);
	repairDoubledWebmOpusCodecDelay(bytes);
	assert.deepEqual(bytes, expected, 'all other track fields, offsets, and packet bytes are identical');
	repairDoubledWebmOpusCodecDelay(bytes);
	assert.deepEqual(bytes, expected);
});

test('repair leaves well-formed WebM without doubled Opus delay unchanged', () => {
	for (const [delay, codec] of [[6_500_000, 'A_OPUS'], [13_000_000, 'A_VORBIS']] as const) {
		const bytes = opusWebm(delay, codec);
		repairDoubledWebmOpusCodecDelay(bytes);
		assert.deepEqual(bytes, opusWebm(delay, codec));
	}
});

test('finite WebM validation refuses a noncanonical DocType before reading its payload', () => {
	const docTypePayload = new Uint8Array(64).fill(0x61);
	const child = join(Uint8Array.of(0x42, 0x82), ebmlSize(docTypePayload.byteLength), docTypePayload);
	const size = ebmlSize(child.byteLength);
	const bytes = join(EBML_ID, size, child);
	const payloadOffset = EBML_ID.byteLength + size.byteLength + 2 + 1;

	assertInvalidWebmBeforeGuard(bytes, payloadOffset);
});

test('finite WebM validation enforces its element cap inside the EBML header', () => {
	// Header + DocType consume two of the 65,536 admitted elements. The final
	// empty child is therefore the first element beyond the cap.
	const emptyChildren = 65_535;
	const payload = new Uint8Array(DOCTYPE.byteLength + emptyChildren * 2);
	payload.set(DOCTYPE);
	for (let index = 0; index < emptyChildren; index += 1) {
		payload.set([0x81, 0x80], DOCTYPE.byteLength + index * 2);
	}
	const size = ebmlSize(payload.byteLength);
	const bytes = join(EBML_ID, size, payload);
	const payloadOffset = EBML_ID.byteLength + size.byteLength;
	const firstOverLimitOffset = payloadOffset + DOCTYPE.byteLength + (emptyChildren - 1) * 2;

	assertInvalidWebmBeforeGuard(bytes, firstOverLimitOffset);
});

function assertInvalidWebmBeforeGuard(bytes: Uint8Array, guardedOffset: number): void {
	const unexpectedRead = new Error('validator read beyond its bounded WebM admission');
	const guarded = new Proxy(bytes, {
		get(target, property) {
			if (typeof property === 'string' && /^\d+$/u.test(property)
				&& Number(property) >= guardedOffset) throw unexpectedRead;
			return Reflect.get(target, property, target) as unknown;
		},
	}) as unknown as Uint8Array;
	assert.throws(
		() => assertFiniteVideoKeyframeContainer(guarded, 'webm'),
		(error: unknown) => error instanceof TypeError && /finite WebM container/u.test(error.message),
	);
}

function ebmlSize(value: number): Uint8Array {
	if (value <= 0x7e) return Uint8Array.of(0x80 | value);
	if (value <= 0x3ffe) return Uint8Array.of(0x40 | (value >>> 8), value & 0xff);
	if (value <= 0x1f_fffe) {
		return Uint8Array.of(0x20 | (value >>> 16), (value >>> 8) & 0xff, value & 0xff);
	}
	throw new RangeError('Fixture EBML payload is too large.');
}

function opusWebm(delay: number, codec = 'A_OPUS'): Uint8Array {
	const bytes = new TextEncoder();
	const element = (id: readonly number[], payload: Uint8Array): Uint8Array => join(Uint8Array.from(id), ebmlSize(payload.length), payload);
	const header = join(bytes.encode('OpusHead'), Uint8Array.of(1, 2, 0x38, 1, 0x80, 0xbb, 0, 0, 0, 0, 0));
	const track = element([0xae], join(
		element([0x86], bytes.encode(codec)), element([0x63, 0xa2], header),
		element([0x56, 0xaa], Uint8Array.of(delay >>> 16, delay >>> 8, delay)),
	));
	const tracks = element([0x16, 0x54, 0xae, 0x6b], track);
	const cluster = element([0x1f, 0x43, 0xb6, 0x75], element([0xa3], Uint8Array.of(0x56, 0xaa, 0x83, 0xc6, 0x5d, 0x40)));
	return join(element([...EBML_ID], DOCTYPE), element([0x18, 0x53, 0x80, 0x67], join(tracks, cluster)));
}

function join(...parts: readonly Uint8Array[]): Uint8Array {
	const result = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
	let offset = 0;
	for (const part of parts) {
		result.set(part, offset);
		offset += part.byteLength;
	}
	return result;
}

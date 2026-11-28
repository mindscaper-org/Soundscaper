/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import * as framePack from '../src/framescaper/native-render-frame-pack-v1.ts';

const { streamFramescaperNativeRgbaFramePackV1 } = framePack;

test('the native frame pack exposes streaming without a whole-pack collector', () => {
	assert.equal(Object.hasOwn(framePack, 'createFramescaperNativeRgbaFramePackV1'), false);
});

function request(overrides: Partial<framePack.FramescaperNativeRgbaFramePackV1Request> = {}) {
	return {
		width: 2, height: 1, frameCount: 2, frameRate: { num: 30_000, den: 1_001 },
		signal: new AbortController().signal,
		assertCurrent() {},
		renderFrame(ordinal: number, output: Uint8Array) { output.fill(ordinal + 1); },
		...overrides,
	} satisfies framePack.FramescaperNativeRgbaFramePackV1Request;
}

async function captureStream(overrides: Partial<framePack.FramescaperNativeRgbaFramePackV1Request> = {}) {
	const chunks: Uint8Array[] = [];
	const result = await streamFramescaperNativeRgbaFramePackV1(
		request(overrides),
		{ write(bytes) { chunks.push(Uint8Array.from(bytes)); } },
	);
	return {
		...result,
		bytes: Uint8Array.from(Buffer.concat(chunks)),
		chunkLengths: chunks.map(({ byteLength }) => byteLength),
	};
}

test('the streaming carrier writes exact dimensions, cadence, ordinals and durations', async () => {
	const result = await captureStream();
	const { bytes } = result;
	const view = new DataView(bytes.buffer);
	assert.equal(new TextDecoder().decode(bytes.subarray(0, 31)), 'framescaper-rgba-frame-pack-v1\n');
	assert.equal(view.getUint32(31, true), 1);
	assert.equal(view.getUint32(35, true), 2);
	assert.equal(view.getUint32(39, true), 1);
	assert.equal(view.getBigUint64(43, true), 2n);
	assert.deepEqual([view.getUint32(51, true), view.getUint32(55, true)], [1_001, 30_000]);
	for (const ordinal of [0, 1]) {
		const offset = 59 + ordinal * 40;
		assert.equal(view.getBigUint64(offset, true), BigInt(ordinal));
		assert.equal(view.getBigInt64(offset + 8, true), BigInt(ordinal));
		assert.equal(view.getBigInt64(offset + 16, true), 1n);
		assert.equal(view.getBigUint64(offset + 24, true), 8n);
		assert.deepEqual(bytes.subarray(offset + 32, offset + 40), new Uint8Array(8).fill(ordinal + 1));
	}
	assert.equal(result.byteLength, 139);
	assert.equal(result.sha256, createHash('sha256').update(bytes).digest('hex'));
});

test('the renderer receives zeroed pixels for each frame after its predecessor', async () => {
	const { bytes } = await captureStream({
		renderFrame(ordinal, output) {
			if (ordinal === 0) output.fill(9);
			else output[0] = 7;
		},
	});
	assert.deepEqual(bytes.subarray(59 + 40 + 32), Uint8Array.of(7, 0, 0, 0, 0, 0, 0, 0));
});

test('direct streaming preserves canonical bytes and digest across exact chunk bounds', async () => {
	const expected = await captureStream();
	const streamed = await captureStream({ maximumChunkBytes: 32 });
	assert.deepEqual(streamed.chunkLengths, [32, 27, 32, 8, 32, 8]);
	assert.deepEqual(streamed.bytes, expected.bytes);
	assert.equal(streamed.byteLength, expected.byteLength);
	assert.equal(streamed.sha256, expected.sha256);
	assert.equal(streamed.chunkCount, streamed.chunkLengths.length);
});

test('an already aborted frame pack rejects before rendering or writing', async () => {
	const controller = new AbortController();
	const failure = new Error('cancelled before streaming');
	controller.abort(failure);
	let renders = 0;
	let writes = 0;
	await assert.rejects(() => streamFramescaperNativeRgbaFramePackV1(request({
		signal: controller.signal,
		renderFrame() { renders += 1; },
	}), { write() { writes += 1; } }), (error: unknown) => error === failure);
	assert.equal(renders, 0);
	assert.equal(writes, 0);
});

test('a stale frame pack rejects before rendering or writing', async () => {
	const failure = new Error('stale before streaming');
	let renders = 0;
	let writes = 0;
	await assert.rejects(() => streamFramescaperNativeRgbaFramePackV1(request({
		assertCurrent() { throw failure; },
		renderFrame() { renders += 1; },
	}), { write() { writes += 1; } }), (error: unknown) => error === failure);
	assert.equal(renders, 0);
	assert.equal(writes, 0);
});

test('a render failure clears reusable pixels and preserves the renderer error', async () => {
	const failure = new Error('renderer failed');
	const renderedPixels: Uint8Array[] = [];
	const writtenLengths: number[] = [];
	await assert.rejects(() => streamFramescaperNativeRgbaFramePackV1(request({
		frameCount: 1,
		renderFrame(_ordinal, output) {
			output.fill(9);
			renderedPixels.push(output);
			throw failure;
		},
	}), { write(bytes) { writtenLengths.push(bytes.byteLength); } }), (error: unknown) => error === failure);
	assert.deepEqual(writtenLengths, [59], 'only the file header may have been written');
	assert.deepEqual(renderedPixels, [new Uint8Array(8)]);
});

test('a sink failure stops streaming before a frame can be rendered', async () => {
	const failure = new Error('sink refused header');
	let renders = 0;
	await assert.rejects(() => streamFramescaperNativeRgbaFramePackV1(request({
		renderFrame() { renders += 1; },
	}), { write() { throw failure; } }), (error: unknown) => error === failure);
	assert.equal(renders, 0);
});

test('abort after rendering prevents writing that frame or rendering another', async () => {
	const controller = new AbortController();
	let renders = 0;
	const parts: Uint8Array[] = [];
	await assert.rejects(() => streamFramescaperNativeRgbaFramePackV1(request({
		signal: controller.signal,
		renderFrame(_ordinal, output) {
			renders += 1;
			output.fill(9);
			controller.abort(new Error('cancelled after render'));
		},
	}), { write(bytes) { parts.push(Uint8Array.from(bytes)); } }), /cancelled after render/u);
	assert.equal(renders, 1);
	assert.equal(parts.reduce((sum, part) => sum + part.byteLength, 0), 59);
});

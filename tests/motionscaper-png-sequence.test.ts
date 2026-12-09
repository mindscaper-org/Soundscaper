/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import CanvasKitInit from 'canvaskit-wasm';
import { crc32, deflateSync } from 'node:zlib';
import { decodeMotionPngPixels } from './browser/helpers/motion-png-pixels.ts';
import { createMotionSurface, motionSurfaceToRgba8 } from '../src/common/editor/motion-surface.ts';
import { encodeMotionPng } from '../src/common/editor/motion-png.ts';
import { createMotionPngSequenceSink } from '../src/common/editor/controller/export/motion-png-sequence.ts';
import { renderMotionFrameSequence, type MotionRenderFrame, type MotionRenderPlan } from '../src/common/editor/controller/export/motion-render-pipeline.ts';
import { createMotionscaperProject } from '../src/motionscaper/editor-project.ts';
import { createMotionscaperRenderRequest } from '../src/motionscaper/editor-render-task.ts';
import { createMotionscaperRevision } from '../src/motionscaper/editor-project-revision.ts';

const kit = await CanvasKitInit();
const plan: MotionRenderPlan = { identity: { projectId: 'motion-1', compositionId: 'comp-1', revisionDigest: 'a'.repeat(64) },
	width: 2, height: 2, firstFrame: 0, frameCount: 2, frameRate: { num: 30, den: 1 } };
function frame(index: number): MotionRenderFrame {
	const surface = createMotionSurface(2, 2, [0.5, 0.25, 0.125, 0.5]);
	surface.pixels.set([0, 0, 0, 0], 0);
	return { index, time: { num: index, den: 30 }, duration: { num: 1, den: 30 }, surface: { ...surface, consumedOperationIds: [] } };
}
function deferred(): Readonly<{ promise: Promise<void>; resolve: () => void }> {
	let resolve!: () => void;
	const promise = new Promise<void>((accept) => { resolve = accept; });
	return { promise, resolve };
}
function tarEntries(bytes: Uint8Array): ReadonlyMap<string, Uint8Array> {
	const entries = new Map<string, Uint8Array>(); const text = new TextDecoder();
	for (let offset = 0; offset + 512 <= bytes.byteLength;) {
		const header = bytes.subarray(offset, offset + 512);
		if (header.every((byte) => byte === 0)) break;
		const name = text.decode(header.subarray(0, 100)).replace(/\0.*$/u, '');
		const size = Number.parseInt(text.decode(header.subarray(124, 136)).replace(/\0.*$/u, '').trim(), 8);
		const checksum = Number.parseInt(text.decode(header.subarray(148, 156)).replace(/\0.*$/u, '').trim(), 8);
		assert.equal(checksum, header.reduce((sum, byte, index) => sum + (index >= 148 && index < 156 ? 32 : byte), 0));
		assert.equal(text.decode(header.subarray(257, 263)), 'ustar\0');
		entries.set(name, bytes.slice(offset + 512, offset + 512 + size));
		offset += 512 + Math.ceil(size / 512) * 512;
	}
	return entries;
}

function renderRequest(frameCount: number, writable?: WritableStream<Uint8Array>) {
	const project = createMotionscaperProject({ id: plan.identity.projectId, compositionId: plan.identity.compositionId, title: 'PNG render',
		width: plan.width, height: plan.height, frameRate: plan.frameRate, durationFrames: frameCount });
	const revision = createMotionscaperRevision(project);
	const sequencePlan = { ...plan, frameCount, identity: { ...plan.identity, revisionDigest: revision.digest } };
	const sink = createMotionPngSequenceSink({ plan: sequencePlan, writable, encode: async surface => encodeMotionPng(kit, surface) });
	return createMotionscaperRenderRequest({ project, compositionId: plan.identity.compositionId, sink,
		acquire: async () => ({ rasterizer: { async rasterize() { throw new Error('Empty scenes have no source rasterization.'); } }, async release() {} }) });
}

test('PNG render groups fast frames into bounded turns with exactly matching archive bytes', async (context) => {
	let completed = 0;
	const yields: number[] = [];
	const setHostTimer = globalThis.setTimeout;
	context.mock.method(globalThis.performance, 'now', () => 0);
	context.mock.method(globalThis, 'setTimeout', (...args: Parameters<typeof setHostTimer>) => {
		if (args[1] === 0) yields.push(completed);
		return setHostTimer(...args);
	});
	const request = renderRequest(70);
	const result = await renderMotionFrameSequence({ ...request, onProgress: frames => { completed = frames; } });
	assert.deepEqual(yields, [1, 33, 65, 70]);
	assert.ok(result.output instanceof Blob);
	yields.length = 0;
	const control = renderRequest(70);
	const sink = { ...control.sink, batchFrameYields: false };
	const everyFrame = await renderMotionFrameSequence({ ...control, sink, onProgress: frames => { completed = frames; } });
	assert.equal(yields.length, 70);
	assert.ok(everyFrame.output instanceof Blob);
	assert.deepEqual(new Uint8Array(await result.output.arrayBuffer()), new Uint8Array(await everyFrame.output.arrayBuffer()));
});

test('PNG work yields to a timed cancellation during the render and before publishing the last frame', async context => {
	let clock = 0;
	context.mock.method(globalThis.performance, 'now', () => clock);
	for (const [cancelAt, lastFrame] of [[2, 4], [10, 10]] as const) {
		let completed = 0, closed = 0, aborted = 0;
		const cancellation = new AbortController();
		const writable = new WritableStream<Uint8Array>({ close() { closed++; }, abort() { aborted++; } });
		const request = renderRequest(10, writable);
		await assert.rejects(renderMotionFrameSequence({ ...request, signal: cancellation.signal, onProgress(frames) {
			completed = frames;
			clock += 3;
			if (frames === cancelAt) setTimeout(() => { cancellation.abort(); }, 0);
		} }), { name: 'AbortError' });
		assert.deepEqual({ completed, closed, aborted, locked: writable.locked }, { completed: lastFrame, closed: 0, aborted: 1, locked: false });
	}
});

test('M05 real PNG encoding preserves straight sRGB colors and transparent pixels', () => {
	const surface = frame(0).surface;
	const encoded = encodeMotionPng(kit, surface);
	assert.deepEqual([...encoded.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
	const decoded = kit.MakeImageFromEncoded(encoded);
	assert.ok(decoded);
	try {
		const rgba = decoded.readPixels(0, 0, { width: 2, height: 2, colorType: kit.ColorType.RGBA_8888,
			alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB });
		assert.ok(rgba instanceof Uint8Array);
		const expected = motionSurfaceToRgba8(surface, 'srgb');
		assert.deepEqual([...rgba.subarray(0, 4)], [0, 0, 0, 0]);
		assert.ok([...rgba].every((value, index) => Math.abs(value - expected[index]!) <= 1));
	} finally { decoded.delete(); }
});

test('preview and PNG output canonicalize pixels that quantize to zero alpha', () => {
	const surface = createMotionSurface(2, 1);
	surface.pixels.set([0.001, 0, 0, 0.001, 0, 0.003, 0, 0.003]);
	const expected = [0, 0, 0, 0, 0, 255, 0, 1];
	assert.deepEqual([...decodeMotionPngPixels(encodeMotionPng(kit, surface)).rgba], expected);
	assert.deepEqual([...motionSurfaceToRgba8(surface, 'srgb')], expected);
	assert.deepEqual([...motionSurfaceToRgba8(surface, 'rec709')], expected);
});

test('M05 transparent PNG sequences contain ordered normal images and exact revision metadata', async () => {
	const sink = createMotionPngSequenceSink({ plan, encode: async (surface) => encodeMotionPng(kit, surface) });
	await sink.write(frame(0)); await sink.write(frame(1));
	const blob = await sink.finish();
	assert.ok(blob instanceof Blob);
	const entries = tarEntries(new Uint8Array(await blob.arrayBuffer()));
	assert.deepEqual([...entries.keys()], ['frames/frame000000000001.png', 'frames/frame000000000002.png', 'sequence.json']);
	const metadata: unknown = JSON.parse(new TextDecoder().decode(entries.get('sequence.json')));
	assert.deepEqual(metadata, { format: 'motionscaper-png-sequence', version: 1, ...plan,
		colorSpace: 'srgb', alphaMode: 'straight', pattern: 'frames/frame%012d.png' });
	const decoded = kit.MakeImageFromEncoded(entries.get('frames/frame000000000001.png')!);
	assert.ok(decoded); decoded.delete();
});

test('M05 streamed sequences backpressure and commit only after the declared complete frame count', async () => {
	const chunks: Uint8Array[] = []; const events: string[] = [];
	const writable = new WritableStream<Uint8Array>({ write(chunk) { chunks.push(new Uint8Array(chunk)); }, close() { events.push('close'); } });
	const sink = createMotionPngSequenceSink({ plan, writable, encode: async (surface) => encodeMotionPng(kit, surface) });
	await sink.write(frame(0));
	await assert.rejects(sink.finish(), /complete/u);
	assert.deepEqual(events, []);
	await sink.write(frame(1));
	assert.equal(await sink.finish(), null);
	assert.deepEqual(events, ['close']);
	assert.ok(chunks.every((chunk) => chunk.byteLength <= 4 * 1024 * 1024));
});

test('M05 sequence abort, wrong frame order and Blob admission leave no completed output', async () => {
	const reasons: unknown[] = [];
	const writable = new WritableStream<Uint8Array>({ abort(reason: unknown) { reasons.push(reason); } });
	const sink = createMotionPngSequenceSink({ plan, writable, encode: async () => new Uint8Array([137]) });
	await assert.rejects(sink.write(frame(1)), /order/u);
	const reason = new DOMException('User cancelled', 'AbortError');
	await sink.abort(reason); await sink.abort(reason);
	assert.deepEqual(reasons, [reason]);
	await assert.rejects(sink.finish(), /closed/u);
	const bounded = createMotionPngSequenceSink({ plan, maximumBlobBytes: 512, encode: async (surface) => encodeMotionPng(kit, surface) });
	await assert.rejects(bounded.write(frame(0)), /Blob.*admission/u);
	await bounded.abort(reason);
});

test('M05 PNG encoding waits for destination backpressure and rejects overlapping frames', async () => {
	const blocked = deferred();
	const entered = deferred();
	let encoded = 0;
	const writable = new WritableStream<Uint8Array>({ async write() { entered.resolve(); await blocked.promise; } });
	const sink = createMotionPngSequenceSink({ plan, writable, encode: async (surface) => { encoded += 1; return encodeMotionPng(kit, surface); } });
	const pending = sink.write(frame(0));
	await entered.promise;
	await assert.rejects(sink.write(frame(1)), /order/u);
	await assert.rejects(sink.finish(), /complete/u);
	assert.equal(encoded, 1);
	blocked.resolve(); await pending;
	await sink.write(frame(1)); await sink.finish();
	assert.equal(encoded, 2);
});

test('M05 destination failure and malformed PNG dimensions cannot publish a completed archive', async () => {
	let closed = false;
	const diskFailure = new Error('Destination is full');
	const writable = new WritableStream<Uint8Array>({ write() { throw diskFailure; }, close() { closed = true; } });
	const sink = createMotionPngSequenceSink({ plan, writable, encode: async (surface) => encodeMotionPng(kit, surface) });
	await assert.rejects(sink.write(frame(0)), (error: unknown) => error === diskFailure);
	await sink.abort(diskFailure);
	assert.equal(closed, false);
	assert.equal(writable.locked, false);
	const malformed = createMotionPngSequenceSink({ plan, encode: async () => encodeMotionPng(kit, createMotionSurface(1, 1)) });
	await assert.rejects(malformed.write(frame(0)), /dimensions/u);
	await malformed.abort(diskFailure);
	await assert.rejects(malformed.finish(), /closed/u);
});

function pngChunk(type: string, body: Uint8Array): Buffer {
	const name = Buffer.from(type); const chunk = Buffer.alloc(body.byteLength + 12);
	chunk.writeUInt32BE(body.byteLength); chunk.set(name, 4); chunk.set(body, 8);
	chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + body.byteLength)), 8 + body.byteLength); return chunk;
}
function pixelsPng(rows: Uint8Array, { width = 2, height = 5, depth = 8, colorType = 6, interlace = 0 } = {}): Buffer {
	const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4);
	header.set([depth, colorType, 0, 0, interlace], 8);
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', header),
		pngChunk('IDAT', deflateSync(rows)), pngChunk('IEND', new Uint8Array())]);
}

test('independent Motion PNG pixels retain exact straight colors through all five PNG row filters', () => {
	const filtered = Uint8Array.from([
		0, 10, 20, 30, 40, 50, 60, 70, 80,
		1, 1, 2, 3, 4, 4, 4, 4, 4,
		2, 8, 8, 8, 8, 8, 8, 8, 8,
		3, 16, 25, 35, 44, 44, 48, 53, 57,
		4, 1, 2, 3, 4, 5, 6, 7, 8,
	]);
	const decoded = decodeMotionPngPixels(pixelsPng(filtered));
	assert.deepEqual([decoded.width, decoded.height], [2, 5]);
	assert.deepEqual([...decoded.rgba], [10, 20, 30, 40, 50, 60, 70, 80,
		1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
		20, 30, 40, 50, 60, 70, 80, 90, 21, 32, 43, 54, 65, 76, 87, 98]);
	const surface = frame(0).surface;
	assert.deepEqual(decodeMotionPngPixels(encodeMotionPng(kit, surface)).rgba, motionSurfaceToRgba8(surface, 'srgb'));
});

test('independent Motion PNG pixels refuse corrupt, truncated, oversized and unsupported output', () => {
	const rows = new Uint8Array(45); const valid = pixelsPng(rows);
	const corrupt = new Uint8Array(valid); corrupt[29] ^= 1;
	assert.throws(() => decodeMotionPngPixels(corrupt), /CRC/u);
	for (const end of [7, 20, valid.length - 1, valid.length - 12]) assert.throws(() => decodeMotionPngPixels(valid.subarray(0, end)), /PNG/u);
	assert.throws(() => decodeMotionPngPixels(pixelsPng(rows, { width: 0 })), /dimensions/u);
	assert.throws(() => decodeMotionPngPixels(pixelsPng(rows, { width: 0xffff_ffff })), /dimensions/u);
	for (const change of [{ depth: 16 }, { colorType: 2 }, { interlace: 1 }]) assert.throws(() => decodeMotionPngPixels(pixelsPng(rows, change)), /RGBA8/u);
	assert.throws(() => decodeMotionPngPixels(pixelsPng(new Uint8Array(44))), /scanlines/u);
	assert.throws(() => decodeMotionPngPixels(pixelsPng(new Uint8Array(46))), /larger than/u);
	rows[0] = 5; assert.throws(() => decodeMotionPngPixels(pixelsPng(rows)), /filter/u);
	assert.throws(() => decodeMotionPngPixels(Buffer.concat([valid, Buffer.from([0])])), /trailing/u);
});

test('independent Motion PNG pixels accept consecutive split image data and refuse critical or reordered chunks', () => {
	const original = pixelsPng(new Uint8Array(45));
	const prefix = original.subarray(0, 33); const compressed = original.subarray(41, 41 + original.readUInt32BE(33));
	const middle = Math.floor(compressed.length / 2);
	const first = pngChunk('IDAT', compressed.subarray(0, middle)); const second = pngChunk('IDAT', compressed.subarray(middle));
	const end = pngChunk('IEND', new Uint8Array());
	const split = Buffer.concat([prefix, first, second, end]);
	assert.deepEqual(decodeMotionPngPixels(split).rgba, new Uint8ClampedArray(40));
	assert.throws(() => decodeMotionPngPixels(Buffer.concat([prefix, pngChunk('FAKE', new Uint8Array()), first, second, end])), /critical/u);
	assert.throws(() => decodeMotionPngPixels(Buffer.concat([prefix, first, pngChunk('tEXt', new Uint8Array()), second, end])), /consecutive/u);
});

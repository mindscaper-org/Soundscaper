/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
	createDesktopAudioCodecRuntime,
	DesktopAudioCodecRuntimeDisposedError,
	type DesktopAudioCodecRendererBridge,
	type DesktopAudioCodecRuntimeSettings,
} from '../src/common/editor/desktop-audio-codec-runtime.ts';
import type { FfmpegOutputSink } from '../src/common/editor/ffmpeg-output-stream.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { createDesktopAudioCodecResult } from '../desktop/desktop-audio-codec-operation-contract.ts';
import { deferred } from './helpers/async-test-control.ts';

test('desktop codec admission rejects malformed settings and never invokes their accessors', async () => {
	const runtime = createDesktopAudioCodecRuntime(unusedBridge());
	const file = wav();
	const accessor = Object.defineProperty({}, 'sampleRate', {
		get() { assert.fail('Settings accessors must not execute.'); },
	});
	const inherited = { sampleRate: 48_000 };
	Object.setPrototypeOf(inherited, null);
	const extraField = { sampleRate: 48_000, [Symbol('unsupported field')]: true };
	const invalidSignal = Object.defineProperty({}, 'signal', { value: 'not an AbortSignal' });
	const invalidAuthority = Object.defineProperty({}, 'assertCurrent', { value: true });
	const invalidConfirmation = Object.defineProperty({}, 'confirmFileSizeWarning', { value: true });
	const invalidSettings: ReadonlyArray<readonly [DesktopAudioCodecRuntimeSettings, RegExp]> = [
		[inherited, /must be a plain record/u],
		[extraField, /unsupported field/u],
		[accessor, /only data properties/u],
		[invalidSignal, /signal must be an AbortSignal/u],
		[invalidAuthority, /assertCurrent must be a function/u],
		[invalidConfirmation, /confirmFileSizeWarning must be a function/u],
	];
	for (const [settings, refusal] of invalidSettings) await assert.rejects(runtime.encodeFile(file, 'flac', settings), refusal);
	runtime.dispose();
});

test('the desktop runtime requires data methods on its codec bridge', () => {
	const missingCancel = { ...unusedBridge() };
	Reflect.deleteProperty(missingCancel, 'cancel');
	assert.throws(() => createDesktopAudioCodecRuntime(missingCancel), /cancel method is unavailable/u);

	const accessor = { ...unusedBridge() };
	Object.defineProperty(accessor, 'execute', { get() { assert.fail('Broker accessors must not execute.'); } });
	assert.throws(() => createDesktopAudioCodecRuntime(accessor), /execute method is invalid/u);

	const invalid = Object.defineProperty({ ...unusedBridge() }, 'execute', { value: true });
	assert.throws(() => createDesktopAudioCodecRuntime(invalid), /execute method is invalid/u);
});

test('emptiness, changed Blob ranges, and missing secure request IDs never reach desktop decode', async (context) => {
	const runtime = createDesktopAudioCodecRuntime(unusedBridge());
	await assert.rejects(runtime.decode(new Blob()), /positive safe byte count/u);
	await assert.rejects(runtime.decode(new ArrayBuffer(0)), /must be non-empty/u);

	const changed = new Blob([Uint8Array.of(0x66, 0x4c, 0x61, 0x43)]);
	context.mock.method(changed, 'slice', () => new Blob());
	await assert.rejects(runtime.decode(changed), /Blob returned unexpected bytes/u);

	context.mock.getter(globalThis, 'crypto', () => undefined);
	await assert.rejects(runtime.decode(new File([Uint8Array.of(1)], 'valid.flac')), /Secure desktop audio request IDs are unavailable/u);
	runtime.dispose();
});

test('desktop output aborts the destination once for preflight failure or a rejected write', async () => {
	const runtime = createDesktopAudioCodecRuntime({
		...unusedBridge(),
		capabilities: admittedCapabilities,
		execute: (request) => createDesktopAudioCodecResult(request, Uint8Array.of(1, 2, 3)),
	});
	const cancelled = new Error('test delivery authority was withdrawn');
	const signal = AbortSignal.abort(cancelled);
	const earlySink = rejectingSink();
	await assert.rejects(runtime.encodeFileToSink(wav(), 'flac', earlySink, { signal }), (error: unknown) => error === cancelled);
	assert.deepEqual(earlySink.events, [cancelled]);

	const destinationRejected = new Error('destination rejected the encoded bytes');
	const writingSink = rejectingSink(destinationRejected);
	await assert.rejects(runtime.encodeFileToSink(wav(), 'flac', writingSink), (error: unknown) => error === destinationRejected);
	assert.deepEqual(writingSink.events, ['open', 'write', destinationRejected]);
	runtime.dispose();
});

test('desktop disposal cancels local legacy audio delivery before it can open the destination', async () => {
	const runtime = createDesktopAudioCodecRuntime(unusedBridge());
	const sink = rejectingSink();
	await assert.rejects(runtime.encodeFileToSink(wav(8_000), 'g711-alaw', sink, {
		onProgress() { runtime.dispose(); },
	}), DesktopAudioCodecRuntimeDisposedError);
	assert.equal(sink.events.length, 1);
	assert.ok(sink.events[0] instanceof DesktopAudioCodecRuntimeDisposedError);
});

test('disposing the desktop runtime releases a late native PCM import acknowledgement', { timeout: 5000 }, async () => {
	const started = deferred<void>();
	const acknowledgement = deferred<{ operationId: string }>();
	const retired = deferred<string>();
	const operationId = `desktop-audio-stream-${'a'.repeat(32)}`;
	const runtime = createDesktopAudioCodecRuntime({
		...unusedBridge(),
		stream(command) {
			if (command.type === 'begin-sndfile-decode') {
				started.resolve();
				return acknowledgement.promise;
			}
			assert.equal(command.type, 'delete');
			retired.resolve(command.operationId);
			return true;
		},
	});
	assert.ok(runtime.openSndfileImport);
	const opening = runtime.openSndfileImport(wav());
	const unexpectedOpen = opening.then(() => { throw new Error('The PCM import completed before native acknowledgement.'); });
	try {
		await Promise.race([started.promise, unexpectedOpen]);
		runtime.dispose();
		await assert.rejects(opening, DesktopAudioCodecRuntimeDisposedError);
		acknowledgement.resolve({ operationId });
		assert.equal(await retired.promise, operationId);
	} finally {
		acknowledgement.resolve({ operationId });
		runtime.dispose();
		await opening.catch(() => undefined);
	}
});

function wav(sampleRate = 48_000): Blob {
	return new Blob([Uint8Array.from(encodeWav([Float32Array.of(0, 0.25, -0.25)], {
		sampleRate, bitDepth: 32, float: true,
	}))], { type: 'audio/wav' });
}

function unusedBridge(): DesktopAudioCodecRendererBridge {
	return {
		capabilities() { assert.fail('The codec capability broker must remain unused.'); },
		execute() { assert.fail('The codec operation broker must remain unused.'); },
		cancel() { assert.fail('The codec operation broker must remain unused.'); },
	};
}

function admittedCapabilities(query: Parameters<DesktopAudioCodecRendererBridge['capabilities']>[0]) {
	return {
		schemaVersion: 2 as const,
		capabilities: query.operations.map((tuple) => ({ ...tuple, available: true, provider: 'bundled', reason: null })),
	};
}

function rejectingSink(writeError?: Error): FfmpegOutputSink<never> & { events: unknown[] } {
	const events: unknown[] = [];
	return {
		events,
		async open(length) { assert.equal(length, 3); events.push('open'); },
		async write(bytes) { assert.deepEqual(bytes, Uint8Array.of(1, 2, 3)); events.push('write'); throw writeError; },
		async close() { assert.fail('A failed delivery cannot seal the destination.'); },
		async abort(reason) { events.push(reason); },
	};
}

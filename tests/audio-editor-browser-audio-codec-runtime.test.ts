/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { ALL_FORMATS, BlobSource, Input } from 'mediabunny';

import {
	BrowserCodecRuntimeDisposedError,
	BrowserCodecRuntimeUnsupportedError,
	createBrowserAudioCodecRuntime,
	type BrowserDedicatedAudioCodecClient,
} from '../src/common/editor/browser-audio-codec-runtime.ts';
import {
	decodeDedicatedAudioFile,
	encodeDedicatedAudioPcm,
} from '../src/common/editor/browser-dedicated-audio-codec.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { deferred } from './helpers/async-test-control.ts';

test('browser audio runtime deinterleaves dedicated decode bytes and rejects inconsistent geometry', async () => {
	const requests: unknown[] = [];
	const pcm = new Uint8Array(4 * Float32Array.BYTES_PER_ELEMENT);
	const view = new DataView(pcm.buffer);
	for (const [index, sample] of [0.25, -0.25, 0.5, -0.5].entries()) {
		view.setFloat32(index * Float32Array.BYTES_PER_ELEMENT, sample, true);
	}
	let malformed = false;
	const client: BrowserDedicatedAudioCodecClient = {
		async encode() { throw new Error('encode was not expected'); },
		async decode(request) {
			requests.push(request);
			return {
				interleaved: pcm,
				frameCount: malformed ? 3 : 2,
				channelCount: 2,
				sampleRate: 48_000,
			};
		},
		dispose() {},
	};
	const runtime = createBrowserAudioCodecRuntime({ codecClient: client, webCodecsAac: false });
	const compressed = new Blob([Uint8Array.of(0x66, 0x4c, 0x61, 0x43, 0)], { type: 'audio/flac' });
	try {
		const decoded = await runtime.decode(compressed);
		assert.deepEqual(decoded.channels.map((channel) => [...channel]), [[0.25, 0.5], [-0.25, -0.5]]);
		assert.equal(decoded.frameCount, 2);
		assert.equal(decoded.sampleRate, 48_000);
		assert.deepEqual(requests, [{
			format: 'flac',
			input: Uint8Array.of(0x66, 0x4c, 0x61, 0x43, 0),
			maximumOutputBytes: 128 * 1024 * 1024,
		}]);
		malformed = true;
		await assert.rejects(runtime.decode(compressed), /inconsistent PCM geometry/u);
	} finally {
		runtime.dispose();
	}
});

test('the browser FLAC runtime publishes mapped audio and metadata through the bounded output sink', async () => {
	const payload = await readFile(new URL('../src/common/editor/flac/flac.wasm', import.meta.url));
	const dependencies = { loadPayload: async () => payload };
	const runtime = createBrowserAudioCodecRuntime({
		codecClient: {
			encode: (request) => encodeDedicatedAudioPcm(request, dependencies),
			decode: (request) => decodeDedicatedAudioFile(request, dependencies),
			dispose() {},
		},
		webCodecsAac: false,
	});
	const left = Float32Array.from({ length: 192 }, (_, index) => (index % 8 - 4) / 8);
	const right = Float32Array.from({ length: 192 }, (_, index) => (index % 6 - 3) / 8);
	const file = new Blob([Uint8Array.from(encodeWav([left, right], {
		sampleRate: 48_000, bitDepth: 32, float: true,
	}))], { type: 'audio/wav' });
	const chunks: Uint8Array<ArrayBuffer>[] = [];
	const events: string[] = [];
	let declaredBytes: number | undefined;
	const metadata = { title: 'Stereo routing — Café', artist: 'Élodie' };
	try {
		const delivery = await runtime.encodeFileToSink(file, 'flac', {
			async open(byteLength) { declaredBytes = byteLength; events.push('open'); },
			async write(bytes) {
				assert.equal(events.at(-1), 'open');
				assert.ok(bytes.byteLength > 0 && bytes.byteLength <= 67);
				chunks.push(Uint8Array.from(bytes));
			},
			async close() { events.push('close'); return new Blob(chunks, { type: 'audio/flac' }); },
			async abort() { events.push('abort'); },
		}, {
			inputChannelCount: 2,
			sampleFormat: 'int24',
			channelMapping: [
				{ inputs: [{ channel: 1, gain: 0.5 }] },
				{ inputs: [{ channel: 0, gain: 1 }] },
			],
			metadata,
			maximumOutputChunkBytes: 67,
		});
		assert.deepEqual(events, ['open', 'close']);
		assert.equal(delivery.extension, '.flac');
		assert.equal(delivery.mimeType, 'audio/flac');
		assert.equal(delivery.output.size, declaredBytes);
		assert.equal(delivery.byteLength, declaredBytes);
		assert.equal(delivery.chunkCount, chunks.length);
		assert.ok(delivery.chunkCount > 1);

		const decoded = await runtime.decode(await delivery.output.arrayBuffer());
		assert.equal(decoded.sampleRate, 48_000);
		assert.equal(decoded.frameCount, left.length);
		assert.deepEqual(decoded.channels, [right.map((sample) => sample * 0.5), left]);

		const independentReader = new Input({ source: new BlobSource(delivery.output), formats: ALL_FORMATS });
		try {
			const { title, artist } = await independentReader.getMetadataTags();
			assert.deepEqual({ title, artist }, metadata);
		} finally { independentReader.dispose(); }
	} finally { runtime.dispose(); }
});

test('disposing during a browser encode withholds the destination from a late codec result', { timeout: 5000 }, async () => {
	const codecStarted = deferred<AbortSignal>();
	const codecResult = deferred<Uint8Array<ArrayBuffer>>();
	const events: string[] = [];
	const runtime = createBrowserAudioCodecRuntime({
		codecClient: {
			async encode(_request, options) {
				assert.ok(options?.signal);
				codecStarted.resolve(options.signal);
				return codecResult.promise;
			},
			async decode() { throw new Error('decode was not expected'); },
			dispose() { events.push('dispose'); },
		},
		webCodecsAac: false,
	});
	const file = new Blob([Uint8Array.from(encodeWav([Float32Array.of(0, 0.5, -0.5)], {
		sampleRate: 48_000, bitDepth: 32, float: true,
	}))]);
	const publishing = runtime.encodeFileToSink(file, 'flac', {
		async open() { events.push('open'); },
		async write() { events.push('write'); },
		async close() { events.push('close'); },
		async abort() { events.push('abort'); },
	}, { sampleFormat: 'int24' });
	try {
		const signal = await Promise.race([
			codecStarted.promise,
			publishing.then(() => { throw new Error('The destination settled before the codec started.'); }),
		]);
		assert.equal(signal.aborted, false);
		runtime.dispose();
		assert.ok(signal.reason instanceof BrowserCodecRuntimeDisposedError);
		codecResult.resolve(Uint8Array.of(0x66, 0x4c, 0x61, 0x43));
		await assert.rejects(publishing, BrowserCodecRuntimeDisposedError);
		assert.deepEqual(events, ['dispose']);
		await assert.rejects(runtime.encodeFile(file, 'flac'), BrowserCodecRuntimeDisposedError);
	} finally {
		codecResult.resolve(new Uint8Array());
		runtime.dispose();
		await publishing.catch(() => undefined);
	}
});

test('browser audio preflight proves the exact AAC tuple before render-sized work', async () => {
	const configurations: unknown[] = [];
	const runtime = createBrowserAudioCodecRuntime({
		webCodecsAac: true,
		audioEncoderProbe: {
			async isConfigSupported(configuration) {
				configurations.push(configuration);
				return { supported: true };
			},
		},
	});
	await runtime.preflightEncodeFile('aac-m4a', {
		frameCount: 48_000,
		sampleRate: 48_000,
		inputChannelCount: 2,
		channelMapping: 'stereo',
		bitRate: 192,
		metadata: { title: 'Complete M4A', year: '2026' },
	});
	assert.deepEqual(configurations, [{
		codec: 'mp4a.40.2', sampleRate: 48_000, numberOfChannels: 2, bitrate: 192_000, aac: { format: 'aac' },
	}]);
	await runtime.preflightEncodeFile('aac-m4a', {
		frameCount: 48_000, sampleRate: 48_000, bitRate: 192,
		metadata: { copyright: '2026 Owner' },
	});
});

test('browser audio preflight accepts metadata for streamed encoding', async () => {
	const runtime = createBrowserAudioCodecRuntime({
		webCodecsAac: false,
	});
	await runtime.preflightEncodeFile('mp3', {
		frameCount: 48_000, sampleRate: 48_000, inputChannelCount: 2,
		bitRate: 192, metadata: { title: 'Written during packaging' },
	});
	await runtime.preflightEncodeFile('wav', { frameCount: 100 });
	assert.equal(runtime.capabilities().formats['aac-m4a']?.available, false);
	assert.equal(runtime.capabilities().formats['aac-adts']?.available, true);
	await runtime.preflightEncodeFile('aac-adts', { frameCount: 1024, sampleRate: 44_100, bitRate: 96 });
});

test('browser audio preflight accepts custom matrices and rejects malformed programmatic mappings', async () => {
	const runtime = createBrowserAudioCodecRuntime({ webCodecsAac: false });
	const settings = { frameCount: 16, sampleRate: 8_000, inputChannelCount: 2 };
	try {
		await runtime.preflightEncodeFile('g711-alaw', {
			...settings, channelMapping: [{ inputs: [{ channel: 1, gain: 0.5 }] }],
		});
		await assert.rejects(runtime.preflightEncodeFile('g711-alaw', {
			...settings, channelMapping: 42,
		}), /custom channel mapping/u);
	} finally { runtime.dispose(); }
});

test('browser codec availability and preflight agree for desktop-only audio exports', async () => {
	const runtime = createBrowserAudioCodecRuntime({ webCodecsAac: true });
	try {
		assert.equal(runtime.capabilities().formats['he-aac-m4a']?.available, false);
		await assert.rejects(runtime.preflightEncodeFile('he-aac-m4a', { frameCount: 1 }), BrowserCodecRuntimeUnsupportedError);
		assert.equal(runtime.capabilities().formats.wma?.available, true);
		assert.equal(runtime.capabilities().formats.ac3?.available, true);
		await runtime.preflightEncodeFile('ac3', { frameCount: 1 });
		for (const format of ['amr-nb', 'amr-wb']) {
			assert.equal(runtime.capabilities().formats[format]?.available, true, format);
			await runtime.preflightEncodeFile(format, { inputChannelCount: 1, frameCount: 1 });
		}
		assert.equal(runtime.capabilities().formats['aac-m4a']?.available, true);
	} finally { runtime.dispose(); }
});

test('browser audio runtime refuses custom FFmpeg but retains the lazy trim-media lease', async () => {
	const events: string[] = [];
	const runtime = createBrowserAudioCodecRuntime({
		webCodecsAac: false,
		createTrimMediaRuntime: async () => {
			events.push('create');
			return {
				async runTrimMediaOperation(operation) {
					events.push('run');
					return operation({ marker: 'trim-lease' } as never);
				},
				dispose() { events.push('dispose'); },
			};
		},
	});
	assert.equal(events.length, 0, 'constructing the audio runtime must not load FFmpeg');
	const first = await runtime.runTrimMediaOperation(async (lease) => {
		events.push((lease as unknown as { marker: string }).marker);
		return 'trimmed';
	});
	const second = await runtime.runTrimMediaOperation(async () => 'again');
	assert.equal(first, 'trimmed');
	assert.equal(second, 'again');
	assert.deepEqual(events, ['create', 'run', 'trim-lease', 'run']);
	runtime.dispose();
	assert.deepEqual(events, ['create', 'run', 'trim-lease', 'run', 'dispose']);
	await assert.rejects(
		() => runtime.runTrimMediaOperation(async () => 'too late'),
		(error) => error instanceof BrowserCodecRuntimeDisposedError,
	);
});

test('browser audio runtime refuses custom FFmpeg and omits unrelated video capabilities', async () => {
	const runtime = createBrowserAudioCodecRuntime({ webCodecsAac: false });
	const wav = encodeWav([Float32Array.of(0)], { sampleRate: 48_000, bitDepth: 32, float: true });
	await assert.rejects(
		() => runtime.encode(wav, 'custom-ffmpeg'),
		(error) => error instanceof BrowserCodecRuntimeUnsupportedError
			&& error.code === 'BROWSER_CODEC_RUNTIME_UNSUPPORTED',
	);
	for (const operation of [
		'encodeVideo',
		'encodeVideoToSink',
		'probeVideoTiming',
		'conformVideoToCfr',
		'runVideoKeyframeEncoderOperation',
		'runProxyMediaOperation',
	] as const) {
		assert.equal(Object.hasOwn(runtime, operation), false, `${operation} must not advertise a missing capability`);
	}
	assert.equal(typeof runtime.runTrimMediaOperation, 'function');
});

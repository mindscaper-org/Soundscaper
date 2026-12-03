/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { ADTS, MP4, BufferSource, EncodedPacketSink, Input } from 'mediabunny';
import { aacLcM4a44_100Fixture } from './helpers/os-audio-codec-fixtures.ts';
import { implicitAacFixture } from './helpers/implicit-sbr-aac-fixture.ts';
import { opaqueIsoHeAacFixture } from './helpers/opaque-iso-aac-fixture.ts';
import { buildDesktopAudioFfmpegPlan } from '../desktop/desktop-audio-ffmpeg-plan.ts';
import { deriveDesktopAudioCodecOperation, type DesktopAudioCodecProviderRuntime } from '../desktop/desktop-audio-codec-broker.ts';
import { loadFdkAacRuntime } from '../desktop/fdk-aac-runtime.ts';
import { muxFdkAac, writeFdkAdts } from '../desktop/fdk-aac-container.ts';
import { supportsFdkAacGeometry } from '../desktop/fdk-aac-geometry.ts';
import { readFdkAacIdentity } from '../desktop/fdk-aac-process.ts';

import { createDesktopAudioCodecRuntimeComposition } from '../desktop/desktop-audio-codec-runtime-composition.ts';
import type { ExternalFfmpegRuntimeAdmission } from '../desktop/external-ffmpeg-preference-service.ts';
import { externalFfmpegExecutablePairClosureSha256 } from '../desktop/external-ffmpeg-node-runtime.ts';
import type { DesktopCodecPreflightResult, DesktopCodecProviderKind } from '../src/common/editor/desktop-codec-coordinator.ts';
import { exactHeAacAudioSpecificConfig, HE_AAC_ENCODER_DELAY } from '../src/common/editor/aac-export-profile.ts';
import { prepareStreamedAudioImport } from '../src/common/editor/browser-streamed-audio-import.ts';
import { validateStreamedAudioOutput } from '../src/common/editor/browser-streamed-audio-output-validation.ts';
import { floatWave } from './helpers/float32-wave-fixture.ts';

const SCRATCH = '/private/desktop-codecs';
const stageRoot = process.env.FDK_AAC_TEST_STAGE;
const target = stageRoot && resolve(stageRoot);
const source = Object.freeze({ sampleRate: 48_000, channelCount: 2, frameCount: 12_501 });

test('the AAC fallback chooses the raw ADTS demuxer for a stored AAC stream', () => {
	const input = Uint8Array.of(0xff, 0xf1, 0x4c, 0x80, 0x2b, 0xff, 0xfc);
	const plan = buildDesktopAudioFfmpegPlan(decodeRequest(input));
	assert.deepEqual(plan.arguments.slice(plan.arguments.indexOf('-f'), plan.arguments.indexOf('-f') + 4),
		['-f', 'aac', '-c:a', 'aac']);
});

test('FDK AAC staging preserves every packet across scratch buffer boundaries', async () => {
	await using directory = await scratch();
	const fixture = new Uint8Array(await implicitAacFixture('he').file.arrayBuffer());
	const adts = Buffer.concat(Array.from({ length: 300 }, () => fixture));
	const path = join(directory.path, 'input.aac');
	const plan = await writeFdkAdts(adts, path, 100_000_000);
	assert.equal(plan?.sampleRate, 24_000);
	assert.equal(plan.frameCount, 300 * 5 * 1024);
	assert.deepEqual(await readFile(path), adts);
	const cancelled = new AbortController();
	cancelled.abort(new Error('AAC staging cancelled'));
	await assert.rejects(writeFdkAdts(adts, join(directory.path, 'cancelled.aac'), 100_000_000, cancelled.signal),
		/AAC staging cancelled/);
	assert.deepEqual(await readdir(directory.path), ['input.aac']);
});

test('raw ADTS staging refuses a truncated suffix and format changes across packets', async () => {
	await using directory = await scratch();
	const fixture = new Uint8Array(await implicitAacFixture('he').file.arrayBuffer());
	const next = (fixture[3]! & 3) * 2048 + fixture[4]! * 8 + (fixture[5]! >>> 5);
	const changedChannels = fixture.slice();
	changedChannels[next + 3] = (changedChannels[next + 3]! & 63) | 64;
	const multipleBlocks = fixture.slice();
	multipleBlocks[next + 6] = multipleBlocks[next + 6]! | 1;
	for (const [name, bytes] of [
		['truncated', fixture.subarray(0, -1)], ['changed-channels', changedChannels], ['multiple-blocks', multipleBlocks],
	] as const) {
		assert.equal(await writeFdkAdts(bytes, join(directory.path, name), 100_000_000), null, name);
	}
	assert.deepEqual(await readdir(directory.path), []);
});

test('FDK AAC channel geometry requires an integral channel count', () => {
	assert.equal(supportsFdkAacGeometry(48_000, 1.5), false);
	assert.equal(supportsFdkAacGeometry(48_000, 2), true);
});

test('the FDK manifest binds the helper protocol as well as the upstream library version', () => {
	const pin = { version: '2.0.3', target: 'linux-x64', byteLength: 100, sha256: 'a'.repeat(64) };
	assert.throws(() => readFdkAacIdentity(Buffer.from(JSON.stringify(pin)), SCRATCH, pin.target), /manifest is invalid/u);
	const current = Buffer.from(JSON.stringify({ ...pin, protocol: 2 }));
	assert.equal(readFdkAacIdentity(current, SCRATCH, pin.target).byteLength, pin.byteLength);
});

test('HE-AAC muxing strips the optional ADTS checksum and rejects an incomplete tail', async () => {
	await using directory = await scratch();
	const fixture = new Uint8Array(await implicitAacFixture('he').file.arrayBuffer());
	const firstLength = (fixture[3]! & 3) * 2048 + fixture[4]! * 8 + (fixture[5]! >>> 5);
	const header = fixture.slice(0, 7);
	const length = firstLength + 2;
	header[1] = header[1]! & 0xfe;
	header[3] = (header[3]! & 0xfc) | (length >>> 11);
	header[4] = (length >>> 3) & 255;
	header[5] = (header[5]! & 31) | ((length & 7) << 5);
	const protectedAdts = Buffer.concat([header, Uint8Array.of(0xab, 0xcd), fixture.subarray(7)]);
	const geometry = { sampleRate: 48_000, channelCount: 2 };
	const frameCount = 5 * 2048 - HE_AAC_ENCODER_DELAY;
	const first = join(directory.path, 'checksum.aac');
	const movie = join(directory.path, 'checksum.m4a');
	await writeFile(first, protectedAdts);
	await muxFdkAac(first, movie, geometry, frameCount, HE_AAC_ENCODER_DELAY, 256_000, true);
	const input = new Input({ source: new BufferSource(await readFile(movie)), formats: [MP4] });
	try {
		const track = await input.getPrimaryAudioTrack();
		assert.ok(track);
		const packet = await new EncodedPacketSink(track).getFirstPacket();
		assert.deepEqual(packet?.data, fixture.subarray(7, firstLength));
	} finally { input.dispose(); }
	const trailing = join(directory.path, 'trailing.aac');
	await writeFile(trailing, Buffer.concat([fixture, fixture.subarray(0, 6)]));
	await assert.rejects(muxFdkAac(trailing, join(directory.path, 'trailing.m4a'), geometry,
		frameCount, HE_AAC_ENCODER_DELAY, 256_000, true), /unexpected packets/u);
});

test('the staged FDK binary encodes and decodes AAC-LC without priming or tail padding', { skip: !target }, async () => {
	await using directory = await scratch();
	const codec = await loadFdkAacRuntime({ runtimeRoot: join(target!, 'runtime'), desktopRoot: join(target!, 'desktop'),
		scratchRoot: directory.path, target: 'linux-x64' });
	assert.ok(codec);
	const pcm = new Float32Array(source.frameCount * source.channelCount);
	for (let frame = 0; frame < source.frameCount; frame += 1) {
		pcm[frame * 2] = Math.sin(2 * Math.PI * 440 * frame / source.sampleRate) * 0.5;
	}
	const request = {
		operation: 'audio-encode', format: 'aac-m4a', settings: { bitrateKbps: 160 },
		input: new Uint8Array(pcm.buffer), maximumOutputBytes: 256_000, ...source,
	} as const;
	const { frameCount, ...closedRequest } = request;
	const encoded = await codec.runtime.execute(closedRequest, { operation: deriveDesktopAudioCodecOperation(closedRequest) }) as
		{ status: string; output: Uint8Array };
	assert.equal(encoded.status, 'executed');
	const validation = new Input({ source: new BufferSource(encoded.output), formats: [MP4] });
	try {
		const track = await validation.getPrimaryAudioTrack();
		assert.equal(await track?.getCodecParameterString(), 'mp4a.40.2');
		assert.ok(Math.abs((await track!.computeDuration()) * source.sampleRate - source.frameCount) < 1);
		assert.ok(Math.abs((await track!.getFirstTimestamp()) * source.sampleRate + 2048) < 1);
	} finally { validation.dispose(); }

	const outcome = await decode(codec.runtime, encoded.output, request.input.byteLength);
	assert.ok(outcome && typeof outcome === 'object' && 'status' in outcome && outcome.status === 'executed');
	assert.deepEqual('decodedGeometry' in outcome && outcome.decodedGeometry, { ...source });
	assert.ok('output' in outcome && outcome.output instanceof Uint8Array);
	const samples = new Float32Array(Uint8Array.from(outcome.output).buffer);
	assert.equal(samples.length, pcm.length);
	let dot = 0, left = 0, right = 0;
	for (let frame = 0; frame < source.frameCount; frame += 1) {
		const i = frame * 2;
		dot += samples[i]! * pcm[i]!;
		left += samples[i]! ** 2;
		right += samples[i + 1]! ** 2;
	}
	assert.ok(dot / left > 0.95 && right / left < 0.001, 'the left-channel tone survives in phase');
	const inputPath = join(directory.path, 'input.pcm');
	const outputPath = join(directory.path, 'output.m4a');
	await writeFile(inputPath, closedRequest.input);
	const size = await codec.encodeStream({ schemaVersion: 1, type: 'audio-stream-job', inputPath, outputPath,
		inputSha256: createHash('sha256').update(closedRequest.input).digest('hex'),
		plan: { schemaVersion: 1, frameCount, maximumOutputBytes: 256_000, tuple: {
			operation: request.operation, format: request.format, sampleRate: request.sampleRate,
			channelCount: request.channelCount, settings: request.settings,
		} },
	}, new AbortController().signal);
	const streamed = await readFile(outputPath);
	assert.equal(size, streamed.length);
	assert.deepEqual(await decode(codec.runtime, streamed, request.input.byteLength), outcome);
});

test('the staged FDK decoder reconstructs implicit HE-AAC v1 and declines HE-AAC v2', { skip: !target }, async () => {
	await using directory = await scratch();
	const codec = await loadFdkAacRuntime({ runtimeRoot: join(target!, 'runtime'), desktopRoot: join(target!, 'desktop'),
		scratchRoot: directory.path, target: 'linux-x64' });
	assert.ok(codec);
	assert.ok(await decode(codec.runtime, aacLcM4a44_100Fixture()));
	assert.ok(await decode(codec.runtime, new Uint8Array(await implicitAacFixture('lc').file.arrayBuffer())));
	// HE-AAC v1 in ADTS uses LC transport signaling. The real SBR
	// payload comes from upstream FDK 2.0.3 encoding a generated 440 Hz tone.
	const he = new Uint8Array(await implicitAacFixture('he').file.arrayBuffer());
	const input = new Input({ source: new BufferSource(he), formats: [ADTS] });
	try {
		const track = await input.getPrimaryAudioTrack();
		assert.equal(await track?.getCodecParameterString(), 'mp4a.40.2');
		assert.equal(await track?.getSampleRate(), 24_000);
	} finally { input.dispose(); }
	for (const bytes of [he, opaqueIsoHeAacFixture()]) {
		const decoded = await decode(codec.runtime, bytes);
		assert.ok(decoded && typeof decoded === 'object' && 'decodedGeometry' in decoded);
		assert.deepEqual(decoded.decodedGeometry, { sampleRate: 48_000, channelCount: 2, frameCount: 10_240 });
	}
	assert.equal(await decode(codec.runtime, new Uint8Array(await implicitAacFixture('ps').file.arrayBuffer())), null);
});

test('HE-AAC v1 export selects its own exact bundled operation', () => {
	const request = {
		operation: 'audio-encode', format: 'he-aac-m4a', settings: { bitrateKbps: 48 },
		input: new Uint8Array(8), maximumOutputBytes: 256_000,
		sampleRate: 48_000, channelCount: 2,
	} as const;
	const operation = deriveDesktopAudioCodecOperation(request);
	assert.equal(operation.profile, 'he-aac-v1');
	assert.equal(operation.codec, 'aac');
	assert.throws(() => deriveDesktopAudioCodecOperation({ ...request, settings: { bitrateKbps: 160 } }));
	assert.throws(() => deriveDesktopAudioCodecOperation({ ...request, channelCount: 6, input: new Uint8Array(24) }));
});

test('the staged FDK encoder writes explicit HE-AAC v1 M4A with sample-accurate playback', { skip: !target }, async () => {
	await using directory = await scratch();
	const codec = await loadFdkAacRuntime({ runtimeRoot: join(target!, 'runtime'), desktopRoot: join(target!, 'desktop'),
		scratchRoot: directory.path, target: 'linux-x64' });
	assert.ok(codec);
	const geometry = { ...source, frameCount: 13_801 };
	const pcm = new Float32Array(geometry.frameCount * source.channelCount);
	for (let frame = 0; frame < geometry.frameCount; frame += 1) {
		pcm[frame * 2] = Math.sin(2 * Math.PI * 440 * frame / source.sampleRate) * 0.5;
	}
	const request = {
		operation: 'audio-encode', format: 'he-aac-m4a', settings: { bitrateKbps: 48 },
		input: new Uint8Array(pcm.buffer), maximumOutputBytes: 256_000,
		sampleRate: source.sampleRate, channelCount: source.channelCount,
	} as const;
	const outcome = await codec.runtime.execute(request, { operation: deriveDesktopAudioCodecOperation(request) });
	assert.ok(outcome && typeof outcome === 'object' && 'status' in outcome && outcome.status === 'executed'
		&& 'output' in outcome && outcome.output instanceof Uint8Array);
	const input = new Input({ source: new BufferSource(outcome.output), formats: [MP4] });
	try {
		const track = await input.getPrimaryAudioTrack();
		assert.ok(track);
		const config = await track.getDecoderConfig();
		assert.ok(exactHeAacAudioSpecificConfig(config?.description, geometry.sampleRate, geometry.channelCount));
		assert.equal(await track.getSampleRate(), source.sampleRate);
		assert.equal(await track.getNumberOfChannels(), source.channelCount);
		assert.equal(Math.round((await track.computeDuration()) * source.sampleRate), geometry.frameCount + 1);
	} finally { input.dispose(); }
	const decoded = await decode(codec.runtime, outcome.output, request.input.byteLength);
	assert.ok(decoded && typeof decoded === 'object' && 'decodedGeometry' in decoded && 'output' in decoded
		&& decoded.output instanceof Uint8Array);
	assert.deepEqual(decoded.decodedGeometry, geometry);
	const samples = new Float32Array(Uint8Array.from(decoded.output).buffer);
	let dot = 0, power = 0;
	for (let frame = 0; frame < geometry.frameCount; frame += 1) {
		dot += samples[frame * 2]! * pcm[frame * 2]!;
		power += pcm[frame * 2]! ** 2;
	}
	assert.ok(dot / power > 0.85, 'the presented tone stays in phase after decoder and encoder delay compensation');

	// Verify the file path used when the renderer stages PCM in bounded chunks.
	const { input: bytes, maximumOutputBytes, ...tuple } = request;
	const inputPath = join(directory.path, 'input.pcm');
	const outputPath = join(directory.path, 'output.m4a');
	await writeFile(inputPath, bytes);
	const size = await codec.encodeStream({ schemaVersion: 1, type: 'audio-stream-job', inputPath, outputPath,
		inputSha256: createHash('sha256').update(bytes).digest('hex'),
		plan: { schemaVersion: 1, tuple, maximumOutputBytes, frameCount: geometry.frameCount },
	}, new AbortController().signal);
	const file = new File([await readFile(outputPath)], 'he-aac.m4a', { type: 'audio/mp4' });
	assert.equal(file.size, size);
	await validateStreamedAudioOutput(file, { ...geometry, format: request.format });
	const prepared = await prepareStreamedAudioImport(file, { desktop: true, reviewedFallback: false,
		desktopCodec: {
			async decode(selected, { maximumOutputBytes }) {
				assert.ok(typeof maximumOutputBytes === 'number');
				const result = await decode(codec.runtime, new Uint8Array(await selected.arrayBuffer()), maximumOutputBytes);
				assert.ok(result && typeof result === 'object' && 'decodedGeometry' in result && 'output' in result
					&& result.output instanceof Uint8Array);
				const interleaved = new Float32Array(Uint8Array.from(result.output).buffer);
				return { sampleRate: geometry.sampleRate, channels: [0, 1].map(channel =>
					Float32Array.from({ length: geometry.frameCount }, (_, frame) => interleaved[frame * 2 + channel]!)) };
			},
		},
	});
	assert.equal(prepared.descriptor.frameCount, geometry.frameCount);
	let frames = 0;
	await prepared.stream({ chunkFrames: 1024, onChunk(channels) { frames += channels[0]!.length; } });
	assert.equal(frames, geometry.frameCount);
});

test('AAC export capability and execution prefer the platform only when its tuple is admitted', async () => {
	const request = {
		operation: 'audio-encode', sampleRate: 48_000, channelCount: 2, format: 'aac-m4a', settings: { bitrateKbps: 160 },
		input: Uint8Array.from(new Uint8Array(8)), maximumOutputBytes: 1024,
	} as const;
	const tuple = { operation: 'audio-encode', format: request.format, sampleRate: 48_000,
		channelCount: 2, settings: request.settings } as const;
	for (const [disposition, expected, outputByte] of [
		['supported', 'operating-system', 2], ['unsupported', 'bundled', 1],
	] as const) {
		const trace: string[] = [];
		const service = createDesktopAudioCodecRuntimeComposition({
			target: 'mac-arm64', scratchRoot: SCRATCH,
			bundledAacRuntime: makeRuntime('bundled', 'supported', trace, Uint8Array.of(1))({ target: 'mac-arm64' }),
			createOperatingSystemRuntime: makeRuntime('operating-system', disposition, trace, Uint8Array.of(2)),
			externalFfmpegPreferences: preferences(() => null),
		});
		const result = await service.capabilities({ schemaVersion: 2, operations: [tuple] });
		assert.equal(result.capabilities[0]?.provider, expected);
		assert.equal(trace[0], 'preflight:operating-system');
		assert.deepEqual((await service.execute(request, executionOptions())).bytes, Uint8Array.of(outputByte));
	}
});

test('AAC content refused by the bundled decoder is sent intact to FFmpeg', async () => {
	const trace: string[] = [];
	const input = Uint8Array.of(0xff, 0xf1, 0x58, 0x80, 0, 0xff, 0xfc);
	const request = { ...decodeRequest(input) } as const;
	const service = createDesktopAudioCodecRuntimeComposition({
		target: 'mac-arm64', scratchRoot: SCRATCH,
		bundledAacRuntime: {
			...makeRuntime('bundled', 'supported', trace, Uint8Array.of(1))({ target: 'mac-arm64' }),
			preflightRequest: () => Promise.resolve({ disposition: 'unsupported', reason: 'AAC profile requires SBR' }),
		},
		createOperatingSystemRuntime: makeRuntime('operating-system', 'supported', trace, Uint8Array.of(2)),
		externalFfmpegPreferences: preferences(() => ({
			...ffmpegAdmission(),
			capabilities: { encoders: ['pcm_f32le'], decoders: ['aac'], muxers: ['wav'], demuxers: ['aac'], filters: [] },
		})),
		createExternalRunner: () => ({
			execute(operation) {
				assert.deepEqual(operation.input, input);
				trace.push('execute:ffmpeg');
				return Promise.resolve({ status: 'executed', output: floatWave(48_000, 2, new Uint8Array(new Float32Array([0.75, 0.25]).buffer)), log: '' });
			},
		}),
	});
	const result = await service.execute(request, executionOptions());
	assert.equal(result.operation, 'audio-decode');
	assert.equal(result.metadata.frameCount, 1);
	assert.deepEqual(trace, ['preflight:bundled', 'execute:ffmpeg']);
});

function decodeRequest(input: Uint8Array) {
	return { operation: 'audio-decode', format: 'aac-m4a', sampleRate: null, channelCount: null,
		settings: { sampleFormat: 'f32le' }, input: Uint8Array.from(input), maximumOutputBytes: 1_000_000 } as const;
}

async function decode(runtime: DesktopAudioCodecProviderRuntime, input: Uint8Array, maximumOutputBytes = 1_000_000): Promise<unknown> {
	const request = { ...decodeRequest(input), maximumOutputBytes };
	const operation = deriveDesktopAudioCodecOperation(request);
	const bound = await runtime.selectRequestRuntime?.(request, { operation });
	assert.ok(bound?.preflightRequest);
	const preflight = await bound.preflightRequest(request, { operation });
	if (preflight.disposition !== 'supported') return null;
	return await bound.execute(request, { operation });
}

async function scratch() {
	const path = await mkdtemp(join(tmpdir(), 'fdk-aac-test-'));
	return { path, async [Symbol.asyncDispose]() { await rm(path, { recursive: true, force: true }); } };
}

function makeRuntime(kind: DesktopCodecProviderKind, disposition: DesktopCodecPreflightResult['disposition'],
	trace: string[], output: Uint8Array) {
	return (_context: { target: string }): DesktopAudioCodecProviderRuntime => ({
		provider: { kind, id: `${kind}-aac-test`, implementation: kind, version: '1.0.0', capabilityGeneration: kind,
			preflight: () => {
				trace.push(`preflight:${kind}`);
				return Promise.resolve(disposition === 'supported' ? { disposition, reason: null } : { disposition, reason: kind });
			} },
		execute: () => Promise.resolve({ status: 'executed', output }),
	});
}
function ffmpegAdmission() {
	const version = '9.0.1', ffmpegPath = '/tools/ffmpeg', ffprobePath = '/tools/ffprobe';
	const ffmpegSha256 = '1'.repeat(64), ffprobeSha256 = '2'.repeat(64);
	return { executablePath: ffmpegPath, version, capabilityGeneration: '4'.repeat(64),
		identity: { version, ffmpegSha256, ffprobePath, ffprobeSha256, executablePairClosureSha256:
			externalFfmpegExecutablePairClosureSha256({ ffmpegPath, ffprobePath, ffmpegSha256, ffprobeSha256 }) },
	};
}
function preferences(admission: () => ExternalFfmpegRuntimeAdmission | null) {
	return { admission, invalidateAdmission: () => Promise.reject(new Error('The test FFmpeg admission must remain available.')) };
}
function executionOptions() { return { signal: new AbortController().signal }; }

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { decodeDedicatedAudioFile } from '../src/common/editor/browser-dedicated-audio-codec.ts';
import { encodeAiff } from '../src/common/editor/aiff.js';
import { encodeWav } from '../src/common/editor/wav.js';
import { openG711WaveEncoder } from '../src/common/editor/legacy-audio/g711-wave-encoder.ts';
import { tryDesktopSndfilePcm } from '../src/common/editor/desktop-sndfile-pcm-transfer.ts';
import { desktopSndfilePcmBytes, normalizeDesktopAudioStreamCommand } from '../desktop/desktop-audio-stream-contract.ts';
import { desktopAudioCodecTargetFor } from '../desktop/desktop-audio-codec-registration.mjs';
import { createDesktopAudioStreamService } from '../desktop/desktop-audio-stream-service.ts';
import { loadSndfileRuntime, readSndfileIdentity } from '../desktop/sndfile-runtime.ts';
import { decodeDesktopVox } from '../src/common/editor/desktop-vox-import.ts';
import { validateStreamedAudioOutput } from '../src/common/editor/browser-streamed-audio-output-validation.ts';

test('Dialogic VOX admits an explicit clock and exactly two 16-bit samples per byte', () => {
	const plan = { schemaVersion: 1, inputBytes: 3, maximumOutputBytes: 56, voxSampleRate: 6_000 };
	assert.deepEqual(normalizeDesktopAudioStreamCommand({ type: 'begin-vox-decode', plan }), {
		type: 'begin-vox-decode', plan,
	});
	for (const change of [{ voxSampleRate: 0 }, { maximumOutputBytes: 55 }, { inputBytes: 0 }, { channels: 2 }]) {
		assert.throws(() => normalizeDesktopAudioStreamCommand({ type: 'begin-vox-decode', plan: { ...plan, ...change } }));
	}
	assert.throws(() => normalizeDesktopAudioStreamCommand({ type: 'begin-wma-decode', plan }));
});

test('native sndfile manifest admits only the exact target and reviewed build version', () => {
	const pin = { version: '1.2.2', protocol: 1, target: 'linux-x64', byteLength: 1024, sha256: 'a'.repeat(64) };
	const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
	assert.equal(readSndfileIdentity(bytes(pin), '/runtime', pin.target).executable, join('/runtime', 'sndfile', 'sndfile-tool'));
	assert.throws(() => readSndfileIdentity(bytes(pin), '/runtime', 'linux-arm64'));
	assert.throws(() => readSndfileIdentity(bytes({ ...pin, sha256: 'b'.repeat(32) }), '/runtime', pin.target));
});

test('a late native VOX lease is released after renderer cancellation', async () => {
	const controller = new AbortController();
	const commands: string[] = [];
	let admit: (value: unknown) => void = () => undefined;
	const lease = new Promise<unknown>(resolve => { admit = resolve; });
	let deleted: () => void = () => undefined;
	const finished = new Promise<void>(resolve => { deleted = resolve; });
	const decoding = decodeDesktopVox(new File([Uint8Array.of(0x17)], 'voice.vox'), {
		sampleRate: 6_000, offsetBytes: 0, signal: controller.signal,
	}, async (command) => {
		commands.push(command.type);
		if (command.type === 'begin-vox-decode') return await lease;
		if (command.type === 'delete') deleted();
		return true;
	});
	controller.abort();
	await assert.rejects(decoding, { name: 'AbortError' });
	admit({ operationId: `desktop-audio-stream-${'a'.repeat(32)}` });
	await finished;
	assert.deepEqual(commands, ['begin-vox-decode', 'delete']);
});

const executable = process.env.SOUNDSCAPER_TEST_SNDFILE_TOOL;
test('native scratch decodes VOX, preserves PCM and G.711 bytes, and validates compressed exports', {
	skip: executable ? false : 'Set SOUNDSCAPER_TEST_SNDFILE_TOOL to the native build output',
}, async () => {
	assert(executable);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-sndfile-test-'));
	const controller = new AbortController();
	try {
		const target = desktopAudioCodecTargetFor(process.platform, process.arch);
		const runtimeRoot = join(root, 'runtime');
		const nativeDir = join(runtimeRoot, 'sndfile');
		const name = process.platform === 'win32' ? 'sndfile-tool.exe' : 'sndfile-tool';
		await mkdir(nativeDir, { recursive: true });
		const pinnedPath = join(nativeDir, name);
		await copyFile(executable, pinnedPath);
		const binary = await readFile(pinnedPath);
		await writeFile(join(root, 'sndfile-manifest.json'), JSON.stringify({
			version: '1.2.2', protocol: 1, target,
			byteLength: binary.byteLength, sha256: createHash('sha256').update(binary).digest('hex'),
		}));
		const runtime = await loadSndfileRuntime({ target, desktopRoot: root, runtimeRoot });
		assert(runtime);
		const owner = {};
		const stream = createDesktopAudioStreamService({
			scratchRoot: root,
			capabilities: async () => { throw new Error('VOX requires its own admission.'); },
			authorizeSndfile: async () => true,
			execute: async (job, signal) => {
				const result = await runtime.execute(job, signal);
				assert(result);
				return result;
			},
		});
		try {
			const wav = await decodeDesktopVox(new File([Uint8Array.of(0xff, 0x17, 0xf0)], 'telephone.vox'), {
				sampleRate: 6_000, offsetBytes: 1, signal: controller.signal,
			}, async command => await stream.command(owner, command));
			assert.equal(wav.name, 'telephone.wav');
			assert.equal(wav.size, 52);
			const buffer = await wav.arrayBuffer();
			assert.deepEqual([...new Int16Array(buffer, 44)], [96, 576, -432, -288]);
			const samples = Float32Array.from({ length: 65_536 }, (_, index) => (index - 32_768) / 32_768);
			for (const pcmFormat of ['wav', 'aiff', 'g711-alaw', 'g711-mulaw'] as const) {
				const companded = pcmFormat === 'g711-alaw' || pcmFormat === 'g711-mulaw';
				const sampleRate = companded ? 8_000 : 48_000;
				const bitDepth = companded ? 8 : 24;
				const frameCount = samples.length - Number(pcmFormat === 'aiff');
				const pcm = new Uint8Array(samples.buffer, 0, frameCount * 4).slice();
				const geometry = { schemaVersion: 1, pcmFormat, frameCount, sampleRate, bitDepth, channelCount: 1 } as const;
				const chunks: Uint8Array[] = [];
				assert.equal(await tryDesktopSndfilePcm({ ...geometry, maximumOutputBytes: desktopSndfilePcmBytes(geometry) },
					async command => await stream.command(owner, command), {
						...geometry, signal: controller.signal, assertCurrent: () => controller.signal.throwIfAborted(),
						async readPcm(write) { await write(pcm); },
						async write(chunk) { chunks.push(chunk); },
					}), true);
				const actual = Buffer.concat(chunks);
				if (companded) {
					const encoder = openG711WaveEncoder({ format: pcmFormat, frameCount, sampleRate, channelCount: 1, bitrateKbps: 64 });
					const reference: Uint8Array[] = [];
					for (let offset = 0; offset < pcm.byteLength; offset += 65_536) {
						const block = pcm.subarray(offset, offset + 65_536);
						reference.push(encoder.write(block, block.byteLength / 4));
					}
					reference.push(encoder.finish());
					assert.deepEqual(actual, Buffer.concat(reference));
				} else {
					const encode = pcmFormat === 'wav' ? encodeWav : encodeAiff;
					const reference = encode([samples.subarray(0, frameCount)], { sampleRate, bitDepth: 24, dither: 'none' });
					assert(reference instanceof Uint8Array);
					assert.deepEqual(actual, Buffer.from(reference));
				}
			}
		} finally { await stream.dispose(); }

		for (const request of [
			{ format: 'flac', settings: { bitDepth: 24, compressionLevel: 5 } },
			{ format: 'ogg-vorbis', settings: { quality: 6 } },
			{ format: 'opus', settings: { bitrateKbps: 160, vbrMode: 1 } },
		] as const) {
			const scratch = await mkdtemp(join(root, 'encode-'));
			const samples = Float32Array.from({ length: 1_003 * 2 }, (_, index) =>
				index < 4 ? [-1, 1, -0.5 / 8388608, 0.5 / 8388608][index]! : 0.2 * Math.sin(index / 15));
			const encodeInput = new Uint8Array(samples.buffer);
			const plan = {
				schemaVersion: 1, maximumOutputBytes: 65536, frameCount: 1_003,
				tuple: { ...request, operation: 'audio-encode', sampleRate: 48_000, channelCount: 2 },
			} as const;
			const inputPath = join(scratch, 'input.pcm');
			const outputPath = join(scratch, 'output.audio');
			await writeFile(inputPath, encodeInput);
			const outputSize = await runtime.execute({
				schemaVersion: 1, type: 'audio-stream-job', plan, inputPath, outputPath,
				inputSha256: createHash('sha256').update(encodeInput).digest('hex'),
			}, controller.signal);
			const result = await readFile(outputPath);
			assert.equal(result.byteLength, outputSize);
			await validateStreamedAudioOutput(new Blob([result]), {
				...request, frameCount: plan.frameCount, sampleRate: 48_000, channelCount: 2,
			});
			if (request.format === 'flac') {
				const decoded = await decodeDedicatedAudioFile({
					format: 'flac', input: Uint8Array.from(result), maximumOutputBytes: encodeInput.byteLength,
				}, { loadPayload: async (_format, url) => new Uint8Array(await readFile(url)) });
				const expected = Float32Array.from(samples, sample => {
					const scaled = sample * 8388608;
					const quantized = Math.sign(scaled) * Math.floor(Math.abs(scaled) + 0.5);
					return Math.max(-8388608, Math.min(8388607, quantized)) / 8388608;
				});
				assert.deepEqual(new Float32Array(decoded.interleaved.buffer), expected);
			}
		}
	} finally { await rm(root, { recursive: true, force: true }); }
});

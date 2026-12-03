/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { encodeAiff } from '../src/common/editor/aiff.js';
import { encodeWav } from '../src/common/editor/wav.js';
import { openG711WaveEncoder } from '../src/common/editor/legacy-audio/g711-wave-encoder.ts';
import { tryDesktopSndfilePcm } from '../src/common/editor/desktop-sndfile-pcm-transfer.ts';
import { desktopSndfilePcmBytes, normalizeDesktopAudioStreamCommand } from '../desktop/desktop-audio-stream-contract.ts';
import { desktopAudioCodecTargetFor } from '../desktop/desktop-audio-codec-registration.mjs';
import { createDesktopAudioStreamService } from '../desktop/desktop-audio-stream-service.ts';
import { loadSndfileRuntime, readSndfileIdentity } from '../desktop/sndfile-runtime.ts';
import { decodeDesktopVox } from '../src/common/editor/desktop-vox-import.ts';
import { createDesktopAudioCodecRuntime } from '../src/common/editor/desktop-audio-codec-runtime.ts';
import { importAndReopenAudio } from './helpers/audio-import-archive-custody.ts';
import { openDesktopSndfileImport } from '../src/common/editor/desktop-sndfile-import.ts';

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

test('automatic PCM decode reserves at most four output bytes per source byte plus its header', () => {
	const plan = { schemaVersion: 1, inputBytes: 64, maximumOutputBytes: 276, pcmDecode: true };
	assert.deepEqual(normalizeDesktopAudioStreamCommand({ type: 'begin-sndfile-decode', plan }), {
		type: 'begin-sndfile-decode', plan,
	});
	assert.throws(() => normalizeDesktopAudioStreamCommand({ type: 'begin-wma-decode', plan }));
	assert.throws(() => normalizeDesktopAudioStreamCommand({ type: 'begin-sndfile-decode', plan: { ...plan, maximumOutputBytes: 277 } }));
});

test('native sndfile manifest admits only the exact target and reviewed build version', () => {
	const pin = { version: '1.2.2', protocol: 2, target: 'linux-x64', byteLength: 1024, sha256: 'a'.repeat(64) };
	const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
	assert.equal(readSndfileIdentity(bytes(pin), '/runtime', pin.target).executable, join('/runtime', 'sndfile', 'sndfile-tool'));
	assert.throws(() => readSndfileIdentity(bytes(pin), '/runtime', 'linux-arm64'));
	assert.throws(() => readSndfileIdentity(bytes({ ...pin, protocol: 1 }), '/runtime', pin.target));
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

test('a BW64 container never acquires the native PCM decoder, regardless of its name', async () => {
	const bw64 = encodeWav([Float32Array.of(0.25, -0.5)], { container: 'bw64', bitDepth: 24 });
	const result = await openDesktopSndfileImport(new File([Uint8Array.from(bw64)], 'recorder.wav'), async () => {
		assert.fail('BW64 belongs to the maintained PCM reader.');
	}, new AbortController().signal);
	assert.equal(result, null);
});

const nativeExportGeometry = { schemaVersion: 1, pcmFormat: 'wav', frameCount: 3,
	sampleRate: 48_000, bitDepth: 16, channelCount: 1 } as const;
const nativeExportPlan = { ...nativeExportGeometry, maximumOutputBytes: desktopSndfilePcmBytes(nativeExportGeometry) };

test('ordinary PCM export can bypass native scratch when its volume lacks space', async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-sndfile-space-'));
	const stream = createDesktopAudioStreamService({
		scratchRoot: root, availableScratchBytes: async () => 1n,
		authorizeSndfile: async () => assert.fail('native codec should not start without scratch space'),
		capabilities: async () => assert.fail('unexpected compressed codec query'),
		execute: async () => assert.fail('unexpected native codec execution'),
	});
	try {
		assert.equal(await stream.command({}, { type: 'begin-sndfile-pcm', plan: nativeExportPlan }), null);
	} finally { await stream.dispose(); await rm(root, { recursive: true, force: true }); }
});

test('ordinary PCM export can bypass native scratch while both codec session slots are occupied', async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-sndfile-slots-'));
	const stream = createDesktopAudioStreamService({
		scratchRoot: root, availableScratchBytes: async () => 1_000n,
		authorizeSndfile: async () => true,
		capabilities: async () => assert.fail('unexpected compressed codec query'),
		execute: async () => assert.fail('unexpected native codec execution'),
	});
	try {
		const begin = { type: 'begin-sndfile-pcm', plan: nativeExportPlan };
		assert.ok(await stream.command({}, begin));
		assert.ok(await stream.command({}, begin));
		assert.equal(await stream.command({}, begin), null);
	} finally { await stream.dispose(); await rm(root, { recursive: true, force: true }); }
});

test('native PCM export reports its failed write even if scratch cleanup also fails', async () => {
	const failure = new Error('disk went offline while writing PCM');
	const cleanup = new Error('cannot remove native scratch files');
	await assert.rejects(tryDesktopSndfilePcm(nativeExportPlan, async command => {
		if (command.type === 'begin-sndfile-pcm') return { operationId: `desktop-audio-stream-${'a'.repeat(32)}` };
		if (command.type === 'write') throw failure;
		if (command.type === 'delete') throw cleanup;
		assert.fail(`unexpected command ${command.type}`);
	}, {
		...nativeExportGeometry, assertCurrent() {},
		async readPcm(write) { await write(new Uint8Array(12)); },
		async write() { assert.fail('must never publish after failure'); },
	}), (error: unknown) => {
		assert.ok(error instanceof AggregateError);
		assert.equal(error.cause, failure);
		assert.deepEqual(error.errors, [failure, cleanup]);
		return true;
	});
});

test('a late native PCM fallback cannot start an export for a project that has closed', async () => {
	let closed = false;
	const projectClosed = new Error('Project closed while preparing the export');
	await assert.rejects(tryDesktopSndfilePcm(nativeExportPlan, async command => {
		assert.equal(command.type, 'begin-sndfile-pcm');
		await Promise.resolve();
		closed = true;
		return null;
	}, {
		...nativeExportGeometry,
		assertCurrent() { if (closed) throw projectClosed; },
		async readPcm() { assert.fail('the scratch lease was never granted'); },
		async write() { assert.fail('no bytes are available to publish'); },
	}), projectClosed);
});

const executable = process.env.SOUNDSCAPER_TEST_SNDFILE_TOOL;
test('native scratch decodes VOX and linear PCM and declines compressed audio', {
	skip: executable ? false : 'Set SOUNDSCAPER_TEST_SNDFILE_TOOL to the native build output',
}, async context => {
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
			version: '1.2.2', protocol: 2, target,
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
			for (const pcmFormat of ['wav', 'aiff'] as const) {
				const sampleRate = 48_000;
				const bitDepth = 24;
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
				const encode = pcmFormat === 'wav' ? encodeWav : encodeAiff;
				const expected = samples.subarray(0, frameCount);
				const reference = encode([expected], { sampleRate, bitDepth, dither: 'none' });
				assert(reference instanceof Uint8Array);
				assert.deepEqual(actual, Buffer.from(reference));
				const decoded = await openDesktopSndfileImport(new File([actual], `sample.${pcmFormat}`),
					async command => await stream.command(owner, command), controller.signal);
				assert(decoded);
				try {
					assert.equal(decoded.sampleRate, sampleRate);
					assert.equal(decoded.channelCount, 1);
					assert.equal(decoded.frameCount, frameCount);
					const output = new Float32Array(frameCount);
					let offset = 0;
					await decoded.stream({ chunkFrames: 7001, onChunk([channel]) {
						assert(channel);
						output.set(channel, offset);
						offset += channel.length;
					} });
					assert.equal(offset, frameCount);
					assert.deepEqual(output, expected);
				} finally { await decoded.dispose(); }
			}
			const au = Buffer.alloc(32);
			au.write('.snd');
			for (const [index, value] of [24, 8, 3, 32_000, 2].entries()) au.writeUInt32BE(value, (index + 1) * 4);
			for (const [index, value] of [-32768, 0, 16384, -8192].entries()) au.writeInt16BE(value, 24 + index * 2);
			const decodedAu = await openDesktopSndfileImport(new File([au], 'stereo.au'),
				async command => await stream.command(owner, command), controller.signal);
			assert(decodedAu);
			try {
				assert.equal(decodedAu.mimeType, 'audio/basic');
				assert.equal(decodedAu.sampleRate, 32_000);
				assert.equal(decodedAu.channelCount, 2);
				await decodedAu.stream({ chunkFrames: 2, onChunk(channels) {
					assert.deepEqual(channels.map(channel => [...channel]), [[-1, 0.5], [0, -0.25]]);
				} });
			} finally { await decodedAu.dispose(); }

			const encoder = openG711WaveEncoder({ format: 'g711-alaw', frameCount: 2, sampleRate: 8_000, channelCount: 1, bitrateKbps: 64 });
			const compressed = new Blob([Uint8Array.from(encoder.write(new Uint8Array(8), 2)), Uint8Array.from(encoder.finish())]);
			assert.equal(await openDesktopSndfileImport(compressed, async command => await stream.command(owner, command), controller.signal), null);
			assert.equal(await openDesktopSndfileImport(new Blob(['fLaCcompressed']), async () => {
				throw new Error('FLAC should bypass libsndfile entirely.');
			}, controller.signal), null);

			const commands: string[] = [];
			const codecRuntime = createDesktopAudioCodecRuntime({
				capabilities: () => { throw new Error('PCM import has its own admission.'); },
				execute: () => { throw new Error('PCM import uses the streaming bridge.'); },
				cancel: () => false,
				async stream(command) {
					commands.push(command.type);
					return await stream.command(owner, command);
				},
			});
			const expected = new Float32Array(4800).fill(0.25);
			for (const [container, extension] of [['bw64', 'bw64'], ['auto', 'wav']] as const) {
				commands.length = 0;
				const bytes = encodeWav([expected], { container, sampleRate: 48_000, bitDepth: 16,
					dither: false, bext: { description: 'Recorder original' }, markers: [{ sampleOffset: 1200, label: 'Sync' }],
				});
				type FixtureRuntime = NonNullable<Parameters<typeof importAndReopenAudio>[2]>['codecRuntime'];
				const { channels, project } = await importAndReopenAudio(context,
					new File([Uint8Array.from(bytes)], `recorder.${extension}`, { type: 'audio/wav' }), {
						desktop: true, codecRuntime: codecRuntime as unknown as FixtureRuntime,
					});
				assert.deepEqual(channels, [expected]);
				assert.equal(project.metadata.bext?.description, 'Recorder original');
				assert.deepEqual(project.timelineAnnotations.map(marker => marker.name), ['Sync']);
				if (container === 'bw64') assert.deepEqual(commands, []);
				else {
					assert.equal(commands[0], 'begin-sndfile-decode');
					assert.equal(commands.at(-1), 'delete');
					assert.equal(commands.filter(type => type === 'read').length, 2);
				}
			}

		} finally { await stream.dispose(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createDesktopAudioCodecResult, DESKTOP_AUDIO_CODEC_OUTPUT_LIMIT_BYTES, normalizeDesktopAudioCodecRequest } from '../desktop/desktop-audio-codec-operation-contract.ts';
import { deriveDesktopAudioCodecOperation } from '../desktop/desktop-audio-codec-broker.ts';
import { buildDesktopAudioFfmpegPlan, deriveDesktopAudioFfmpegCapabilityTuple } from '../desktop/desktop-audio-ffmpeg-plan.ts';
import { createDesktopAudioCodecRuntimeComposition } from '../desktop/desktop-audio-codec-runtime-composition.ts';
import { resolveExternalFfmpegTarget } from '../desktop/external-ffmpeg-node-runtime.ts';
import { createExternalFfmpegPreferenceNodeProbe } from '../desktop/external-ffmpeg-preference-node-probe.ts';
import type { DesktopAudioCodecRendererBridge } from '../src/common/editor/desktop-audio-codec-runtime.ts';
import { readProfileForSelectedPath } from '../desktop/read-selection-service.js';
import { acceptsFile, mimeTypeForPath, validateFileChoice } from '../desktop/validation.js';
import { createDesktopAudioCodecRuntime } from '../src/common/editor/desktop-audio-codec-runtime.ts';
import { identifyDesktopAudioInput } from '../src/common/editor/desktop-audio-input-format.ts';
import { isImportFileName } from '../src/common/editor/import-file-extensions.ts';
import { desktopCodecPreloadContext } from './helpers/desktop-codec-preload-context.ts';
import { nativeDtsFixture } from './helpers/dts-native-audio-fixture.ts';

const HEADER = new TextEncoder().encode('DTSHDHDR');
const RAW_SYNC_WORDS = [
	[0x7f, 0xfe, 0x80, 0x01], [0xfe, 0x7f, 0x01, 0x80],
	[0x1f, 0xff, 0xe8, 0x00], [0xff, 0x1f, 0x00, 0xe8],
	[0x64, 0x58, 0x20, 0x25],
];

test('desktop file pickers expose raw and wrapped Coherent Acoustics audio through selected ranges', () => {
	for (const [extension, mime] of [['dts', 'audio/vnd.dts'], ['dtshd', 'audio/vnd.dts.hd']] as const) {
		const path = `/tmp/Surround.${extension.toUpperCase()}`;
		assert.ok(isImportFileName(path));
		assert.equal(mimeTypeForPath(path), mime);
		for (const purpose of ['project', 'media', 'audio-video', 'audio']) {
			assert.ok(acceptsFile(purpose, path));
			assert.equal(readProfileForSelectedPath(purpose, path), 'selected-range-v1');
			assert.ok(validateFileChoice({ purpose }).filters.some(
				(filter: { extensions: readonly string[] }) => filter.extensions.includes(extension),
			));
		}
	}
});

test('Coherent Acoustics framing chooses the demuxer regardless of the filename', () => {
	for (const syncWord of RAW_SYNC_WORDS) {
		const bytes = Uint8Array.from(syncWord);
		assert.equal(identifyDesktopAudioInput(new File([bytes], 'surround.dtshd'), bytes, undefined), 'dts');
		assert.equal(identifyDesktopAudioInput(bytes, bytes, undefined), 'dts');
	}
	assert.equal(identifyDesktopAudioInput(new File([HEADER], 'surround.dts'), HEADER, undefined), 'dtshd');
	assert.equal(identifyDesktopAudioInput(HEADER, HEADER, undefined), 'dtshd');
	const junk = Uint8Array.of(0);
	assert.throws(() => identifyDesktopAudioInput(new File([junk], 'surround.dts'), junk, undefined), /cannot determine/);
	assert.throws(() => identifyDesktopAudioInput(new File([junk], 'reel.aud'), junk, undefined), /cannot determine/);
});

test('Coherent Acoustics is import-only and uses fixed input arguments with extension decode enabled', () => {
	const wrapper = new Uint8Array(40);
	wrapper.set(HEADER);
	wrapper[15] = 4;
	wrapper.set(new TextEncoder().encode('STRMDATA'), 20);
	wrapper[35] = 4;
	wrapper.set(RAW_SYNC_WORDS[0]!, 36);
	for (const [format, input] of [['dts', Uint8Array.from(RAW_SYNC_WORDS[0]!)], ['dtshd', wrapper]] as const) {
		const request = normalizeDesktopAudioCodecRequest({
			operation: 'audio-decode', format, input, sampleRate: null, channelCount: null,
			settings: { sampleFormat: 'f32le' }, maximumOutputBytes: 8192,
		});
		const operation = deriveDesktopAudioCodecOperation(request);
		assert.equal(operation.codec, 'dca');
		assert.equal(operation.container, format);
		const tuple = deriveDesktopAudioFfmpegCapabilityTuple(request);
		assert.deepEqual(tuple.demuxerAnyOf, [format]);
		assert.deepEqual(tuple.decoderAnyOf, ['dca']);
		assert.deepEqual(tuple.filterAllOf, ['aresample']);
		const arguments_ = buildDesktopAudioFfmpegPlan(request).arguments;
		assert.deepEqual(arguments_.slice(arguments_.indexOf('-f'), arguments_.indexOf('-i')),
			['-f', format, '-c:a', 'dca', '-err_detect', 'explode']);
		for (const option of ['-core_only', '-ar', '-ac', '-downmix']) assert.ok(!arguments_.includes(option));
		if (format === 'dtshd') {
			for (const truncated of [wrapper.subarray(0, 20), wrapper.subarray(0, 39)]) {
				assert.throws(() => buildDesktopAudioFfmpegPlan({ ...request, input: truncated }), /DTS-HD/);
			}
		}
		assert.throws(() => normalizeDesktopAudioCodecRequest({
			...request, operation: 'audio-encode', sampleRate: 48_000, channelCount: 6, settings: { bitrateKbps: 768 },
		}), /format/);
	}
});

test('desktop imports retain the decoder channel count and clock across the preload bridge', async () => {
	const runtime = await runtimeThroughPreload((request) => {
		assert.equal(request.format, 'dts');
		assert.equal(request.sampleRate, null);
		assert.equal(request.channelCount, null);
		assert.equal(request.maximumOutputBytes, DESKTOP_AUDIO_CODEC_OUTPUT_LIMIT_BYTES);
		return Promise.resolve(createDesktopAudioCodecResult(request, new Uint8Array(7 * 4),
			{ sampleRate: 96_000, channelCount: 7, frameCount: 1 }));
	});
	try {
		const decoded = await runtime.decode(nativeDtsFixture(), { sampleRate: 44_100 });
		assert.equal(decoded.sampleRate, 96_000);
		assert.equal(decoded.originalSampleRate, null);
		assert.equal(decoded.channels.length, 7);
	} finally { runtime.dispose(); }
});

// FFmpeg FATE dts/dcadec-suite samples are supplied locally for this interoperability test.
const FATE_CASES = [
	['core_51_24_48_768_0', '95653e7d94307a9d467c28ae10883440dcc39f06ac79d7401b27eb422cd99009', 48_000, 6, 3072],
	['xch_61_24_48_768', 'db7c44e47b3c01c57829ac9947a0e77aa93798475773e1f2fd74f99a607c48b7', 48_000, 7, 3072],
	['x96_51_24_96_1509', 'd4d4df6d83042799df124fe48d3465381c57f4f3b2483cb0fe8aa52ea403a9f5', 96_000, 6, 6144],
	['xbr_xxch_71_24_48_3840', 'b24e66db937a45b7ce522b773388d29492a88e83fc8680930be00c5987ac93a1', 48_000, 8, 3072],
	['xll_71_24_96_768', 'd2911b34183f7379359cf914ee93228796894e0b0f0055e6ee5baefa4fd6a923', 96_000, 8, 6144],
	['xll_51_24_48_none', 'c445bb746c6afc920761b55b00932053d64a96d3d08cd9cad4c759a892fae4cd', 48_000, 6, 3072],
] as const;
const ffmpeg = process.env.SCAPE_DTS_FFMPEG;
const corpus = process.env.SCAPE_DTS_FATE_DIR;

test('real FFmpeg imports the Coherent Acoustics core and extensions through the desktop broker', {
	skip: !ffmpeg || !corpus,
}, async () => {
	assert.ok(ffmpeg && corpus);
	const scratchRoot = await mkdtemp(join(tmpdir(), 'scape-dts-'));
	try {
		const target = resolveExternalFfmpegTarget(process.platform, process.arch);
		const probe = createExternalFfmpegPreferenceNodeProbe({
			platform: process.platform, architecture: process.arch, workingDirectory: scratchRoot,
		});
		const result = await probe(ffmpeg);
		assert.equal(result.status, 'available');
		const { evidence, capabilities } = result;
		const service = createDesktopAudioCodecRuntimeComposition({
			target, scratchRoot,
			externalFfmpegPreferences: {
				admission: () => ({ executablePath: evidence.executablePath, version: evidence.identity.version,
					capabilityGeneration: evidence.capabilities.digest, identity: evidence.identity, capabilities }),
				invalidateAdmission() { throw new Error('The local FFmpeg pair changed.'); },
			},
		});
		const runtime = await runtimeThroughPreload(request => service.execute(request,
			{ signal: new AbortController().signal }));
		try {
			const raw = await runtime.decode(nativeDtsFixture());
			assert.deepEqual([raw.sampleRate, raw.channels.length, raw.frameCount], [48_000, 2, 5120]);
			for (const [stem, sha256, rate, channels, frames] of FATE_CASES) {
				const name = `${stem}.dtshd`;
				const bytes: Buffer<ArrayBuffer> = await readFile(join(corpus, name));
				assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256);
				const decoded = await runtime.decode(new File([bytes], name), { sampleRate: 44_100 });
				assert.deepEqual([decoded.sampleRate, decoded.channels.length, decoded.frameCount], [rate, channels, frames], name);
				assert.ok(decoded.channels.some(channel => channel.some(sample => sample !== 0)), name);
				if (stem === 'xll_51_24_48_none') {
					const chunk = bytes.indexOf('STRMDATA');
					assert.ok(chunk >= 0);
					const body = bytes.subarray(chunk + 16, chunk + 16 + Number(bytes.readBigUInt64BE(chunk + 8)));
					const rawXll = await runtime.decode(new File([body], 'coreless.dts'));
					assert.deepEqual(rawXll.channels, decoded.channels);
				}
			}
		} finally { runtime.dispose(); }
	} finally { await rm(scratchRoot, { recursive: true, force: true }); }
});

async function runtimeThroughPreload(execute: DesktopAudioCodecRendererBridge['execute']) {
	const { runDesktopAudioCodecOperation } = await desktopCodecPreloadContext<{
		runDesktopAudioCodecOperation(request: unknown): Promise<unknown>;
	}>(async (channel, input) => {
		assert.equal(channel, 'soundscaper:v1:codecs:audio:execute');
		return await execute(normalizeDesktopAudioCodecRequest(input));
	});
	return createDesktopAudioCodecRuntime({
		capabilities() { throw new Error('Import resolves the decoder from the source.'); },
		async execute(request) { return structuredClone(await runDesktopAudioCodecOperation(request)); },
		cancel() {},
	});
}

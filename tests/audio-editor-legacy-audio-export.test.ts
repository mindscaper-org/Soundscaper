/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { validateSaveChoice } from '../desktop/validation.js';
import { encodeBrowserAudioFileStreamed } from '../src/common/editor/browser-audio-streamed-encode.ts';
import { amrProfile, isAmrFormat } from '../src/common/editor/amr/amr-profile.ts';
import { openBrowserAudioEncodeWorkerSession } from '../src/common/editor/browser-audio-encode-stream-session.ts';
import { LEGACY_AUDIO_FILE_FORMATS, legacyAudioFileProfile } from '../src/common/editor/legacy-audio/legacy-audio-export.ts';
import { legacyAudioExportProfile } from '../src/common/editor/legacy-audio/legacy-audio-profile.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { openLegacyAudioDecoder, openLegacyAudioEncoder } from '../src/common/editor/legacy-audio/legacy-audio-codec.ts';
import { validateLegacyAudioOutput } from '../src/common/editor/legacy-audio/legacy-audio-export-validation.ts';
import { normalizeMediaExportSettings } from '../src/common/editor/media-export.js';
import type { TemporaryFileSink } from '../src/common/editor/controller/export/temporary-export.ts';
import { normalizeEditorExportSettings } from '../src/common/editor/controller/export/export-settings.ts';

const legacyPayload = () => readFile(new URL('../src/common/editor/legacy-audio/legacy-audio.wasm', import.meta.url));
const apePayload = () => readFile(new URL('../src/common/editor/ape/ape-encoder.wasm', import.meta.url));

test('Monkey’s Audio export keeps the requested PCM geometry and folds surround by default', () => {
	const plan = normalizeMediaExportSettings('ape', { inputChannelCount: 6, sampleRate: 96_000 });
	assert.deepEqual([plan.format, plan.extension, plan.mimeType, plan.sampleRate, plan.channelCount],
		['ape', 'ape', 'audio/ape', 96_000, 2]);
	assert.equal(normalizeMediaExportSettings('ape', { inputChannelCount: 1 }).channelCount, 1);
	assert.throws(() => normalizeMediaExportSettings('ape', { inputChannelCount: 6, channelMapping: 'preserve' }), /at most 2/u);
	assert.equal(normalizeEditorExportSettings({ format: 'ape' }, 96_000).sampleRate, 96_000);
	const save = validateSaveChoice({ purpose: 'audio', suggestedName: 'Mix.ape' });
	assert.equal(save.suggestedName, 'Mix.ape');
	assert.ok(save.filters.some((filter: Readonly<{ extensions: readonly string[] }>) => filter.extensions.includes('ape')));
});

test('Monkey’s Audio export writes an exact seek table and decodes each 24-bit sample with FFmpeg', async () => {
	const frameCount = 147_457;
	const request = { format: 'ape', frameCount, sampleRate: 32_000, channelCount: 2, settings: {} } as const;
	const session = await openBrowserAudioEncodeWorkerSession(request, { loadApePayload: apePayload });
	const pcm = Float32Array.from({ length: frameCount * 2 }, (_, index) => {
		return Math.round(Math.sin(index / 137) * 7_000_000) / 8_388_608;
	});
	const output: Uint8Array[] = [];
	try {
		for (let offset = 0; offset < frameCount; offset += 4096) {
			const frames = Math.min(frameCount - offset, 4096);
			output.push(session.write(new Uint8Array(pcm.buffer, offset * 8, frames * 8), frames));
		}
		const final = session.finish();
		const bytes = Buffer.concat([...output, final.bytes]);
		bytes.set(final.prefixPatch);
		const read = (offset: number, length: number) => bytes.subarray(offset, offset + length);
		await validateLegacyAudioOutput('ape', bytes.length, request, async (offset, length) => read(offset, length));
		const decoder = await openLegacyAudioDecoder(bytes.length, 'ape', read, legacyPayload);
		try {
			assert.equal(decoder.sampleRate, request.sampleRate);
			assert.equal(decoder.channelCount, request.channelCount);
			let position = 0;
			for (let block = decoder.read(); block; block = decoder.read()) {
				assert.deepEqual(block, pcm.slice(position, position + block.length));
				position += block.length;
			}
			assert.equal(position, pcm.length);
		} finally { decoder.close(); }
		bytes.writeUInt32LE(bytes.readUInt32LE(76), 80);
		await assert.rejects(validateLegacyAudioOutput('ape', bytes.length, request, async (offset, length) => read(offset, length)), /requested PCM geometry/u);
	} finally { session.close(); }
});

test('silent MLP and TrueHD validate compact minor access units', async () => {
	for (const format of ['mlp', 'truehd'] as const) {
		const settings = { format, frameCount: 1_281, sampleRate: 48_000, channelCount: 1, bitrateKbps: 0 };
		const encoder = await openLegacyAudioEncoder(settings, legacyPayload);
		try {
			const bytes = Buffer.concat([encoder.write(new Uint8Array(settings.frameCount * 4), settings.frameCount), encoder.finish()]);
			const reads: number[] = [];
			await validateLegacyAudioOutput(format, bytes.length, settings, async (offset, length) => {
				reads.push(length);
				return bytes.subarray(offset, offset + length);
			});
			assert.deepEqual(reads, [bytes.length]);
			const secondOffset = (bytes.readUInt16BE() & 0x0fff) * 2;
			bytes.writeUInt16BE(bytes.readUInt16BE(2), secondOffset + 2);
			await assert.rejects(() => validateLegacyAudioOutput(format, bytes.length, settings,
				async (offset, length) => bytes.subarray(offset, offset + length)), /raw stream profile/u);
		} finally { encoder.close(); }
	}
});

test('MLP and TrueHD preserve both rails of signed 24-bit PCM', async () => {
	for (const format of ['mlp', 'truehd'] as const) {
		const values = [-1, -8_388_607 / 8_388_608, 0, 4_194_305 / 8_388_608, 8_388_607 / 8_388_608];
		const frames = 800;
		const input = Float32Array.from({ length: frames }, (_, index) => values[index % values.length]!);
		const settings = { format, frameCount: frames, sampleRate: 48_000, channelCount: 1, bitrateKbps: 0 };
		const encoder = await openLegacyAudioEncoder(settings, legacyPayload);
		let bytes: Buffer;
		try { bytes = Buffer.concat([encoder.write(new Uint8Array(input.buffer), frames), encoder.finish()]); }
		finally { encoder.close(); }
		const decoder = await openLegacyAudioDecoder(bytes.length, format, (offset, length) => bytes.subarray(offset, offset + length), legacyPayload);
		try {
			const output: number[] = [];
			for (let block = decoder.read(); block; block = decoder.read()) output.push(...block);
			assert.equal(output.length, input.length);
			for (const [index, sample] of output.entries()) assert.equal(sample, input[index], `${format} sample ${index}`);
		} finally { decoder.close(); }
	}
});

test('standalone mono codecs have usable default settings for stereo sources', () => {
	for (const [format, rate] of [['g722', 16_000], ['g711-alaw', 8_000], ['g726', 8_000], ['amr-nb', 8_000], ['amr-wb', 16_000]] as const) {
		const plan = normalizeMediaExportSettings(format, { inputChannelCount: 2 });
		assert.equal(plan.sampleRate, rate, format);
		assert.equal(plan.channelCount, 1, format);
	}
	assert.throws(() => normalizeMediaExportSettings('g711-alaw', { inputChannelCount: 2, channelCount: 2 }), /at most 1/u);
	const settings = normalizeEditorExportSettings({ format: 'g711-alaw', bitRate: 32 }, 48_000);
	assert.throws(() => normalizeMediaExportSettings(settings.format, settings), /unsupported settings/iu);
});

test('G.723.1 validates bounded packet groups and observes a pending cancellation between groups', async () => {
	const bytes = new Uint8Array(24 * 2049);
	const expected = { frameCount: 240 * 2049, sampleRate: 8_000, channelCount: 1 };
	const reads: number[] = [];
	const controller = new AbortController();
	const cancelled = new Error('cancelled packet validation');
	await assert.rejects(() => validateLegacyAudioOutput('g723-1', bytes.length, expected, async (offset, length) => {
		controller.signal.throwIfAborted();
		reads.push(length);
		if (offset === 0) setTimeout(() => controller.abort(cancelled), 0);
		return bytes.subarray(offset, offset + length);
	}), cancelled);
	assert.deepEqual(reads, [24 * 1024]);
});

test('raw Dolby and AAC validation rejects inconsistent frame overhead', async () => {
	const dolby = new Uint8Array(770);
	dolby.set([0x0b, 0x77, 0x01, 0x80, 0x34, 0x80]);
	const expected = { frameCount: 1, sampleRate: 48_000, channelCount: 2, settings: { bitrateKbps: 192 } };
	await assert.rejects(() => validateLegacyAudioOutput('eac3', dolby.length, expected,
		async (offset, length) => dolby.subarray(offset, offset + length)), /raw stream profile/u);

	const adtsHeader = [0xff, 0xf1, 0x4c, 0x80, 0x01, 0x1f, 0xfc, 0x00];
	const adts = Uint8Array.from([...adtsHeader, ...adtsHeader]);
	const readAdts = async (offset: number, length: number) => adts.subarray(offset, offset + length);
	await validateLegacyAudioOutput('aac-adts', adts.length, expected, readAdts);
	adts[5] = 0x1e;
	await assert.rejects(() => validateLegacyAudioOutput('aac-adts', adts.length, expected, readAdts), /raw stream profile/u);
});

test('very short lossless exports present the source samples before the restart-group padding', async () => {
	for (const format of ['mlp', 'truehd'] as const) {
		for (const sampleRate of [48_000, 96_000]) {
			const input = Float32Array.of(0.25, 0, -0.5);
			const settings = { format, frameCount: input.length, sampleRate, channelCount: 1, bitrateKbps: 0 };
			const encoder = await openLegacyAudioEncoder(settings, legacyPayload);
			let bytes: Buffer;
			try { bytes = Buffer.concat([encoder.write(new Uint8Array(input.buffer), input.length), encoder.finish()]); }
			finally { encoder.close(); }
			await validateLegacyAudioOutput(format, bytes.length, settings, async (offset, length) => bytes.subarray(offset, offset + length));
			const decoder = await openLegacyAudioDecoder(bytes.length, format, (offset, length) => bytes.subarray(offset, offset + length), legacyPayload);
			try {
				const output: number[] = [];
				for (let block = decoder.read(); block; block = decoder.read()) output.push(...block);
				const paddedFrames = sampleRate === 48_000 ? 640 : 1_280;
				assert.equal(output.length, paddedFrames);
				assert.deepEqual(output.slice(0, input.length), [...input]);
				assert.ok(output.slice(input.length).every(sample => sample === 0));
			} finally { decoder.close(); }
		}
	}
});

test('an AMR packet that fails inside the codec cannot be retried after partial progress', async () => {
	const bytes = await readFile(new URL('../src/common/editor/amr/amr.wasm', import.meta.url));
	const session = await openBrowserAudioEncodeWorkerSession({
		format: 'amr-nb', frameCount: 320, sampleRate: 8_000, channelCount: 1, settings: { bitrateKbps: 12.2 },
	}, { loadAmrPayload: async () => bytes });
	try {
		const samples = new Float32Array(320);
		samples[200] = NaN;
		assert.throws(() => session.write(new Uint8Array(samples.buffer), 320), /non-finite/u);
		assert.throws(() => session.write(new Uint8Array(320 * 4), 320), /closed/u);
	} finally { session.close(); }
});

test('the MPEG-2 worker route rejects an MPEG-1 tuple before loading WASM', async () => {
	let fetched = false;
	await assert.rejects(() => openBrowserAudioEncodeWorkerSession({
		format: 'mp2-lsf', frameCount: 1_152, sampleRate: 48_000, channelCount: 2, settings: { bitrateKbps: 96 },
	}, { loadLegacyAudioPayload() { fetched = true; return legacyPayload(); } }), /sample rate/u);
	assert.equal(fetched, false);
});

test('staged audio geometry is checked against the admitted export plan', async () => {
	const wav = voiceFixture();
	for (const [settings, cause] of [
		[{ frameCount: 123 }, /frame count/u],
		[{ channelCount: 2, channelMapping: 'mono' }, /output channel count/u],
	] as const) {
		await assert.rejects(() => encodeBrowserAudioFileStreamed(wav, 'g722', settings, undefined, {
			createSink() { throw new Error('opened an output sink'); },
		}), cause);
	}
});

test('cancellation while opening the sink never starts an encode worker', async () => {
	const controller = new AbortController();
	const cancelled = new Error('export cancelled while opening destination');
	const events: string[] = [];
	await assert.rejects(() => encodeBrowserAudioFileStreamed(voiceFixture(), 'g722', { signal: controller.signal }, undefined, {
		async createSink() { controller.abort(cancelled); return fixtureSink(events); },
		openSession() { throw new Error('opened a codec worker'); },
	}), cancelled);
	assert.deepEqual(events, ['abort']);
});

test('encoder sessions are released before temporary files are validated or aborted', async () => {
	for (const fail of [false, true]) {
		const events: string[] = [];
		const result = encodeBrowserAudioFileStreamed(voiceFixture(), 'g722', {}, undefined, {
			async createSink() { return fixtureSink(events); },
			async openSession() {
				return {
					async write() { if (fail) throw new Error('encode stopped'); return Uint8Array.of(1); },
					async finish() { return { bytes: new Uint8Array(), prefixPatch: new Uint8Array() }; },
					close() { events.push('release'); },
				};
			},
			async validateOutput() { events.push('validate'); },
		});
		if (fail) {
			await assert.rejects(result, /encode stopped/u);
			assert.deepEqual(events, ['release', 'abort']);
		} else {
			await (await result).cleanup();
			assert.deepEqual(events, ['release', 'validate', 'remove']);
		}
	}
});

test('cleanup retains the failed write even if the worker and destination also fail to close', async () => {
	const writeError = new Error('write failed');
	const closeError = new Error('codec close failed');
	const sinkError = new Error('sink abort failed');
	const result = encodeBrowserAudioFileStreamed(voiceFixture(), 'g722', {}, undefined, {
		async createSink() { return { ...fixtureSink([]), async abort() { throw sinkError; } }; },
		async openSession() {
			return {
				async write() { throw writeError; },
				async finish() { throw new Error('unexpected finish'); },
				close() { throw closeError; },
			};
		},
	});
	await assert.rejects(result, error => {
		assert.ok(error instanceof AggregateError);
		assert.equal(error.cause, writeError);
		assert.deepEqual(error.errors, [writeError, closeError, sinkError]);
		return true;
	});
});

function voiceFixture(): Blob {
	return new Blob([Uint8Array.from(encodeWav([Float32Array.of(0, 0.1, 0.2)], { sampleRate: 16_000, float: true, bitDepth: 32 }))]);
}

function fixtureSink(events: string[]): TemporaryFileSink {
	const packets: Uint8Array<ArrayBuffer>[] = [];
	return {
		persistent: false,
		async write(packet) { packets.push(Uint8Array.from(packet as Uint8Array)); },
		async writeAt(position, chunk) {
			assert.ok(packets[0] && position + chunk.byteLength <= packets[0].byteLength);
			packets[0].set(chunk as Uint8Array, position);
		},
		async close() { return new Blob(packets); },
		async remove() { events.push('remove'); },
		async abort() { events.push('abort'); },
	};
}

test('bounded WAV staging encodes every legacy audio file and validates its published bytes', async () => {
	const [payload, amrPayload, ape] = await Promise.all([
		readFile(new URL('../src/common/editor/legacy-audio/legacy-audio.wasm', import.meta.url)),
		readFile(new URL('../src/common/editor/amr/amr.wasm', import.meta.url)),
		apePayload(),
	]);
	for (const format of [...LEGACY_AUDIO_FILE_FORMATS, 'ac3', 'amr-nb', 'amr-wb'] as const) {
		const { sampleRates, channelCounts } = format === 'ac3' ? legacyAudioExportProfile(format)
			: isAmrFormat(format) ? { sampleRates: amrProfile(format).sampleRates, channelCounts: [1] }
				: legacyAudioFileProfile(format);
		for (const sampleRate of sampleRates) {
			for (const channelCount of channelCounts) {
				const frames = 4607;
				const input = Array.from({ length: channelCount }, (_unused, channel) =>
					Float32Array.from({ length: frames }, (_empty, index) => Math.sin(index * (0.13 + channel * 0.01)) * 0.2));
				const wav = encodeWav(input, { float: true, bitDepth: 32, sampleRate });
				const encoded = await encodeBrowserAudioFileStreamed(new Blob([Uint8Array.from(wav)]), format, { sampleRate }, undefined, {
					async openSession(request) {
						const session = await openBrowserAudioEncodeWorkerSession(request, {
							loadLegacyAudioPayload: async () => payload, loadAmrPayload: async () => amrPayload, loadApePayload: async () => ape,
						});
						return {
							async write(bytes, count) { return session.write(bytes, count); },
							async finish() { return session.finish(); },
							close: session.close,
						};
					},
				});
				try {
					assert.ok(encoded.blob.size > 0, `${format} ${sampleRate} Hz ${channelCount} channels`);
				} finally { await encoded.cleanup(); }
			}
		}
	}
});

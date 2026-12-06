/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { acceptsFile, mimeTypeForPath } from '../desktop/validation.js';
import { browserAudioCapabilities } from '../src/common/editor/browser-audio-export-capabilities.ts';
import { openBrowserAudioEncodeWorkerSession } from '../src/common/editor/browser-audio-encode-stream-session.ts';
import { validateStreamedAudioOutput } from '../src/common/editor/browser-streamed-audio-output-validation.ts';
import { inspectLegacyAudioImportFormat } from '../src/common/editor/legacy-audio/legacy-audio-import-admission.ts';
import { sndfilePcmContainerMimeType } from '../src/common/editor/sndfile-pcm-input.ts';
import { normalizeMediaExportSettings } from '../src/common/editor/media-export.js';
import { createMusepackDecoder } from '../src/common/editor/musepack/musepack-runtime.ts';

const payload = () => readFile(new URL('../src/common/editor/musepack/musepack.wasm', import.meta.url));

test('Musepack is available as a browser export and uses a supported clock and layout', () => {
	assert.equal(browserAudioCapabilities(false).formats.musepack?.available, true);
	const settings = normalizeMediaExportSettings('musepack', { inputChannelCount: 6 });
	assert.equal(settings.extension, 'mpc');
	assert.equal(settings.channelCount, 2);
	assert.throws(() => normalizeMediaExportSettings('musepack', { sampleRate: 96_000 }), /Musepack/u);
});

for (const [sampleRate, channelCount, frameCount] of [[44_100, 2, 19_427], [37_800, 1, 1], [32_000, 1, 4000]] as const) {
	test(`Musepack SV8 streams ${frameCount} frames at ${sampleRate} Hz with ${channelCount} channels`, async () => {
		const encoder = await openBrowserAudioEncodeWorkerSession({
			format: 'musepack', sampleRate, channelCount, frameCount, settings: {},
		}, { loadMusepackPayload: payload });
		const parts: Uint8Array<ArrayBuffer>[] = [];
		const sine = (frame: number, channel: number) => 0.4 * Math.cos(2 * Math.PI * (500 + channel * 400) * frame / sampleRate);
		try {
			for (let start = 0; start < frameCount; start += 1421) {
				const frames = Math.min(1421, frameCount - start);
				const bytes = new Uint8Array(frames * channelCount * 4);
				const view = new DataView(bytes.buffer);
				for (let i = 0; i < frames * channelCount; i++) {
					view.setFloat32(i * 4, sine(start + Math.floor(i / channelCount), i % channelCount), true);
				}
				parts.push(encoder.write(bytes, frames));
			}
			const end = encoder.finish();
			assert.equal(end.prefixPatch.length, 0);
			parts.push(end.bytes);
		} finally { encoder.close(); }
		const format = 'musepack';
		const expected = { format, sampleRate, channelCount, frameCount } as const;
		const file = new File(parts, 'render.MPC');
		assert.equal(await inspectLegacyAudioImportFormat(file), format);
		await validateStreamedAudioOutput(file, expected);
		await assert.rejects(validateStreamedAudioOutput(file.slice(0, -1), expected), /Musepack/u);
		const bytes = new Uint8Array(await file.arrayBuffer());
		const decoder = await createMusepackDecoder(bytes.length, (offset, length) => bytes.subarray(offset, offset + length), payload);
		assert.equal(decoder.sampleRate, sampleRate);
		assert.equal(decoder.channelCount, channelCount);
		assert.equal(decoder.frameCount, frameCount);
		let samples = 0;
		let error = 0;
		try {
			for (let pcm = decoder.read(); pcm; pcm = decoder.read()) {
				for (const sample of pcm) {
					const reference = sine(Math.floor(samples / channelCount), samples % channelCount);
					error += (sample - reference) ** 2;
					samples++;
				}
			}
		} finally { decoder.close(); }
		assert.equal(samples, frameCount * channelCount);
		if (frameCount > 1) assert.ok(error / samples < 0.006, `mean squared error ${error / samples}`);
	});
}

test('the shared MPC extension keeps Akai samples on the libsndfile route', async () => {
	const name = 'sample.mpc';
	const bytes = new Uint8Array(12);
	bytes.set([1, 4]);
	assert.equal(acceptsFile('audio', name), true);
	const mimeType = mimeTypeForPath(name);
	assert.equal(sndfilePcmContainerMimeType(bytes, bytes.length), mimeType);
	assert.equal(await inspectLegacyAudioImportFormat(new File([bytes], name, { type: mimeType }), { desktop: true }), null);
});

for (const version of [7, 8]) {
	test(`imports stock Musepack SV${version} with its original sample clock and duration`, async () => {
		const bytes = await readFile(new URL(`./fixtures/musepack/tone-sv${version}.mpc`, import.meta.url));
		const file = new File([bytes], 'tones.mpc');
		const desktopFile = new File([bytes], file.name, { type: mimeTypeForPath(file.name) });
		assert.equal(sndfilePcmContainerMimeType(bytes.subarray(0, 12), bytes.length), null);
		assert.equal(await inspectLegacyAudioImportFormat(desktopFile, { desktop: true }), 'musepack');
		assert.equal(await inspectLegacyAudioImportFormat(file), 'musepack');
		const decode = async (input: Uint8Array) =>
			createMusepackDecoder(input.length, (offset, length) => input.subarray(offset, offset + length), payload);
		const decoder = await decode(bytes);
		try {
			assert.equal(decoder.sampleRate, 44_100);
			assert.equal(decoder.channelCount, 2);
			assert.equal(decoder.frameCount, 4410);
			const pcm = decoder.read();
			assert.equal(pcm?.length, 8820);
			assert.equal(decoder.read(), null);
			for (const [channel, frequency] of [[0, 500], [1, 900]] as const) {
				let squaredError = 0;
				for (let frame = 0; frame < 4410; frame++) {
					const expected = 12000 / 32768 * Math.sin(2 * Math.PI * frequency * frame / 44_100);
					squaredError += (pcm![frame * 2 + channel]! - expected) ** 2;
				}
				assert.ok(squaredError / 4410 < 0.006);
			}
		} finally { decoder.close(); }
		const truncated = async () => {
			const incomplete = await decode(bytes.subarray(0, 100));
			try { incomplete.read(); } finally { incomplete.close(); }
		};
		await assert.rejects(truncated, /Musepack/u);
	});
}

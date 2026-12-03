/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { encodeBrowserAudioFileStreamed } from '../src/common/editor/browser-audio-streamed-encode.ts';
import { amrProfile, isAmrFormat } from '../src/common/editor/amr/amr-profile.ts';
import { openBrowserAudioEncodeWorkerSession } from '../src/common/editor/browser-audio-encode-stream-session.ts';
import { LEGACY_AUDIO_FILE_FORMATS, legacyAudioFileProfile } from '../src/common/editor/legacy-audio/legacy-audio-export.ts';
import { legacyAudioExportProfile } from '../src/common/editor/legacy-audio/legacy-audio-profile.ts';
import { encodeWav } from '../src/common/editor/wav.js';

test('bounded WAV staging encodes every legacy audio file and validates its published bytes', async () => {
	const [payload, amrPayload] = await Promise.all([
		readFile(new URL('../src/common/editor/legacy-audio/legacy-audio.wasm', import.meta.url)),
		readFile(new URL('../src/common/editor/amr/amr.wasm', import.meta.url)),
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
							loadLegacyAudioPayload: async () => payload, loadAmrPayload: async () => amrPayload,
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

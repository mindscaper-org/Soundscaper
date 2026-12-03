/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { acceptsFile, mimeTypeForPath, validateFileChoice } from '../desktop/validation.js';
import { inspectLegacyAudioImportFormat } from '../src/common/editor/legacy-audio/legacy-audio-import-admission.ts';
import { isImportFileName, LEGACY_AUDIO_IMPORT_FILE_TYPES } from '../src/common/editor/import-file-extensions.ts';
import { nativeDtsFixture } from './helpers/dts-native-audio-fixture.ts';

const encode = (name: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(name);
const file = (name: string, ...parts: BlobPart[]): File => new File(parts, name);

test('File Open and Import admit the new audio extensions on web and desktop', () => {
	for (const [suffix, mimeType] of Object.entries(LEGACY_AUDIO_IMPORT_FILE_TYPES)) {
		const name = `Recording${suffix.toUpperCase()}`;
		assert.ok(isImportFileName(name), name);
		assert.equal(mimeTypeForPath(name), mimeType, name);
		for (const purpose of ['project', 'media', 'audio-video', 'audio']) {
			assert.ok(acceptsFile(purpose, name), `${purpose} ${name}`);
			assert.ok(validateFileChoice({ purpose }).extensions.includes(suffix.slice(1)));
		}
		assert.equal(acceptsFile('video', name), false, name);
	}
});

test('self-identifying legacy formats use their header and retain established desktop providers', async () => {
	const wideband = file('Voice.amr', encode('#!AMR-WB\n'));
	const ac3 = file('Audio.ac3', Uint8Array.of(0x0b, 0x77, 0, 0, 0, 8 << 3, 0));
	const dts = file('Audio.dts', Uint8Array.of(0x7f, 0xfe, 0x80, 1));
	const eac3 = file('Audio.ac3', Uint8Array.of(0x0b, 0x77, 0, 0x7f, 0x34, 16 << 3, 0));
	const mlp = file('Audio.mlp', Uint8Array.of(0, 0, 0, 0, 0xf8, 0x72, 0x6f, 0xbb));
	const truehd = file('Audio.truehd', Uint8Array.of(0, 0, 0, 0, 0xf8, 0x72, 0x6f, 0xba));
	for (const [source, format] of [[wideband, 'amr'], [ac3, 'ac3'], [dts, 'dts']] as const) {
		assert.equal(await inspectLegacyAudioImportFormat(source), format);
		assert.equal(await inspectLegacyAudioImportFormat(source, { desktop: true }), null);
	}
	for (const [source, format] of [[eac3, 'eac3'], [mlp, 'mlp'], [truehd, 'truehd']] as const) {
		assert.equal(await inspectLegacyAudioImportFormat(source), format);
		assert.equal(await inspectLegacyAudioImportFormat(source, { desktop: true }), format);
	}
	assert.equal(await inspectLegacyAudioImportFormat(file('Unknown.eac3', encode('unrelated'))), null);
	assert.equal(await inspectLegacyAudioImportFormat(file('Audio.dts', Uint8Array.of(0x64, 0x58, 0x20, 0x25))), null);
	assert.equal(await inspectLegacyAudioImportFormat(nativeDtsFixture(), { desktop: true }), 'dts');
});

test('voice and ATRAC WAV admission checks the fmt tag and does not claim ordinary WAV', async () => {
	function wave(tag: number): File {
		const bytes = new Uint8Array(36);
		bytes.set(encode('RIFF'));
		bytes.set(encode('WAVEfmt '), 8);
		const view = new DataView(bytes.buffer);
		view.setUint32(4, bytes.length - 8, true);
		view.setUint32(16, 16, true);
		view.setUint16(20, tag, true);
		view.setUint16(22, 1, true);
		view.setUint32(24, 16_000, true);
		return file('Recording.wav', bytes);
	}
	assert.equal(await inspectLegacyAudioImportFormat(wave(0x270)), 'atrac-wav');
	assert.equal(await inspectLegacyAudioImportFormat(wave(0x28f)), 'voice-wav');
	assert.equal(await inspectLegacyAudioImportFormat(wave(1)), null);
	assert.equal(await inspectLegacyAudioImportFormat(wave(6)), 'voice-wav');
	assert.equal(await inspectLegacyAudioImportFormat(wave(7)), 'voice-wav');
});

test('AAC-LC, MPEG Layer I and explicitly named raw streams qualify independently', async () => {
	assert.equal(await inspectLegacyAudioImportFormat(file('Recording.aac', Uint8Array.of(0xff, 0xf1, 0x4c, 0x80, 0x01, 0x1f, 0xfc, 0))), 'aac');
	assert.equal(await inspectLegacyAudioImportFormat(file('Recording.aac', Uint8Array.of(0xff, 0xf1, 0x8c, 0x80, 0x01, 0x1f, 0xfc, 0))), null);
	assert.equal(await inspectLegacyAudioImportFormat(file('Recording.mp1', Uint8Array.of(0xff, 0xff, 0x24, 0))), 'mpeg-audio');
	assert.equal(await inspectLegacyAudioImportFormat(file('Recording.mp3', Uint8Array.of(0xff, 0xfb, 0x94, 0))), null);
	for (const [suffix, format] of [['g722', 'g722'], ['g723_1', 'g723-1'], ['g726le', 'g726le'], ['g729', 'g729'], ['aptx-hd', 'aptx-hd']] as const) {
		assert.equal(await inspectLegacyAudioImportFormat(file(`Recording.${suffix}`, Uint8Array.of(1))), format);
	}
	assert.equal(await inspectLegacyAudioImportFormat(file('Recording.bin', Uint8Array.of(1))), null);
});

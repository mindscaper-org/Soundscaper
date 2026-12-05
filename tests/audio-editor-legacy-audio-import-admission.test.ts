/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { acceptsFile, mimeTypeForPath, validateFileChoice } from '../desktop/validation.js';
import { stageSelectedApeAudio } from '../src/common/editor/legacy-audio/ape-audio-staging.ts';
import { inspectLegacyAudioImportFormat } from '../src/common/editor/legacy-audio/legacy-audio-import-admission.ts';
import { isImportFileName, LEGACY_AUDIO_IMPORT_FILE_TYPES } from '../src/common/editor/import-file-extensions.ts';
import { DESKTOP_LINKED_ORIGINAL_RANGE_MAXIMUM_BYTES } from '../src/common/editor/storage/desktop-linked-original-range-reader.ts';
import { nativeDtsFixture } from './helpers/dts-native-audio-fixture.ts';
import { nativeApeFixture } from './helpers/native-ape-fixture.ts';

const encode = (name: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(name);
const file = (name: string, ...parts: BlobPart[]): File => new File(parts, name);
function layerOneFrame(): Uint8Array<ArrayBuffer> {
	const bytes = new Uint8Array(64);
	bytes.set([0xff, 0xff, 0x24, 0]); // Layer I, 64 kb/s, 48 kHz, stereo.
	return bytes;
}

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
	const wideband = file('Voice.amr', encode('#!AMR-WB\n'), Uint8Array.of(0x7c));
	const ac3 = file('Audio.ac3', Uint8Array.of(0x0b, 0x77, 0, 0, 0, 8 << 3, 0), new Uint8Array(121));
	const dts = file('Audio.dts', Uint8Array.of(0x7f, 0xfe, 0x80, 1));
	const eac3 = file('Audio.ac3', Uint8Array.of(0x0b, 0x77, 0, 0x7f, 0x34, 16 << 3, 0), new Uint8Array(249));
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

test('Monkey’s Audio qualifies by signature through desktop and web import', async () => {
	const { file: original } = nativeApeFixture();
	const id3 = Uint8Array.of(73, 68, 51, 3, 0, 0, 0, 0, 0, 0);
	for (const desktop of [false, true]) {
		assert.equal(await inspectLegacyAudioImportFormat(original, { desktop }), 'ape');
		assert.equal(await inspectLegacyAudioImportFormat(file('recording.bin', original), { desktop }), 'ape');
		assert.equal(await inspectLegacyAudioImportFormat(file('tagged.ape', id3, original), { desktop }), 'ape');
		assert.equal(await inspectLegacyAudioImportFormat(file('invalid.ape', encode('MAC ')), { desktop }), null);
	}
});

test('desktop APE staging copies bounded ranges and retires the temporary file once', async () => {
	const rangeBytes = DESKTOP_LINKED_ORIGINAL_RANGE_MAXIMUM_BYTES;
	const source = new Blob([new Uint8Array(rangeBytes), Uint8Array.of(42)]);
	const writes: ArrayBuffer[] = [];
	let removed = 0, aborted = 0;
	const createSink: NonNullable<Parameters<typeof stageSelectedApeAudio>[2]> = () => Promise.resolve({
		persistent: true,
		write(input) {
			assert.ok(input instanceof ArrayBuffer);
			writes.push(input);
			return Promise.resolve();
		},
		close: mimeType => Promise.resolve(new Blob(writes, { type: mimeType })),
		remove() { removed++; return Promise.resolve(); },
		abort() { aborted++; return Promise.resolve(); },
	});
	const staged = await stageSelectedApeAudio(source, undefined, createSink);
	assert.deepEqual(writes.map(input => input.byteLength), [rangeBytes, 1]);
	assert.deepEqual(await staged.blob.slice(-1).bytes(), Uint8Array.of(42));
	await Promise.all([staged.remove(), staged.remove()]);
	assert.equal(removed, 1);
	const stop = new AbortController();
	await assert.rejects(stageSelectedApeAudio(source, stop.signal, async () => {
		const sink = await createSink();
		return { ...sink, write(input) { stop.abort(); return sink.write(input); } };
	}), { name: 'AbortError' });
	assert.equal(aborted, 1);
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
	assert.equal(await inspectLegacyAudioImportFormat(file('recording.bin', wave(7))), 'voice-wav');
});

test('AAC-LC, MPEG Layer I and explicitly named raw streams qualify independently', async () => {
	assert.equal(await inspectLegacyAudioImportFormat(file('Recording.aac', Uint8Array.of(0xff, 0xf1, 0x4c, 0x80, 0x01, 0x1f, 0xfc, 0))), 'aac');
	assert.equal(await inspectLegacyAudioImportFormat(file('Recording.aac', Uint8Array.of(0xff, 0xf1, 0x8c, 0x80, 0x01, 0x1f, 0xfc, 0))), null);
	assert.equal(await inspectLegacyAudioImportFormat(file('Recording.mp1', layerOneFrame())), 'mpeg-audio');
	assert.equal(await inspectLegacyAudioImportFormat(file('Recording.mp3', Uint8Array.of(0xff, 0xfb, 0x94, 0))), null);
	for (const [suffix, format] of [['g722', 'g722'], ['g723_1', 'g723-1'], ['g726le', 'g726le'], ['g729', 'g729'], ['aptx-hd', 'aptx-hd']] as const) {
		assert.equal(await inspectLegacyAudioImportFormat(file(`Recording.${suffix}`, Uint8Array.of(1))), format);
	}
	assert.equal(await inspectLegacyAudioImportFormat(file('Recording.bin', Uint8Array.of(1))), null);
});

test('raw MIME identifies opaque names without overriding a concrete codec suffix', async () => {
	const bytes = Uint8Array.of(1, 2, 3, 4);
	assert.equal(await inspectLegacyAudioImportFormat(new File([bytes], 'download.bin', { type: 'audio/g722' })), 'g722');
	assert.equal(await inspectLegacyAudioImportFormat(new File([bytes], 'speech.g726le', { type: 'audio/g722' })), 'g726le');
	assert.equal(await inspectLegacyAudioImportFormat(new File([bytes], 'bitmap.png', { type: 'audio/g722' })), null);
});

test('first frame must fit and follow the supported ADTS or MPEG header syntax', async () => {
	assert.equal(await inspectLegacyAudioImportFormat(file('Short.mp1', layerOneFrame().subarray(0, 4))), null);
	assert.equal(await inspectLegacyAudioImportFormat(file('Short.aac', Uint8Array.of(0xff, 0xf1, 0x4c, 0x80, 0x09, 0x1f, 0xfc))), null);
	assert.equal(await inspectLegacyAudioImportFormat(file('Reserved.aac', Uint8Array.of(0xff, 0xe1, 0x4c, 0x80, 0x01, 0x1f, 0xfc, 0))), null);
	const wrongLayer = layerOneFrame(); wrongLayer[1] = 0xfe & ~4;
	assert.equal(await inspectLegacyAudioImportFormat(file('Mixed.mp1', layerOneFrame(), wrongLayer)), null);
});

test('leading ID3 validates flags and matching footers before claiming the codec', async () => {
	const tag = Uint8Array.of(73, 68, 51, 4, 0, 16, 0, 0, 0, 0);
	const footer = Uint8Array.of(51, 68, 73, 4, 0, 16, 0, 0, 0, 0);
	assert.equal(await inspectLegacyAudioImportFormat(file('Valid.mp1', tag, footer, layerOneFrame())), 'mpeg-audio');
	const mismatchedFooter = footer.slice(); mismatchedFooter[4] = 1;
	assert.equal(await inspectLegacyAudioImportFormat(file('WrongFooter.mp1', tag, mismatchedFooter, layerOneFrame())), null);
	const invalidTag = tag.slice(); invalidTag[5] = 1;
	assert.equal(await inspectLegacyAudioImportFormat(file('ReservedFlag.mp1', invalidTag, layerOneFrame())), null);
});

test('source-read failures are retained rather than downgraded to an unknown profile', async () => {
	const cause = new Error('The selected WMA could not be read.');
	class Inaccessible extends File {
		override slice(): Blob {
			const chunk = new Blob();
			chunk.arrayBuffer = () => Promise.reject(cause);
			return chunk;
		}
	}
	await assert.rejects(inspectLegacyAudioImportFormat(new Inaccessible([new Uint8Array(200)], 'Locked.wma')), error => error === cause);
});

test('Dolby and AMR magic must be followed by a complete supported frame', async () => {
	const amr = encode('#!AMR-WB\n');
	assert.equal(await inspectLegacyAudioImportFormat(file('Short.awb', amr)), null);
	assert.equal(await inspectLegacyAudioImportFormat(file('Short.awb', amr, Uint8Array.of(4))), null);
	assert.equal(await inspectLegacyAudioImportFormat(file('Reserved.awb', amr, Uint8Array.of(0x87))), null);
	assert.equal(await inspectLegacyAudioImportFormat(file('Short.ac3', Uint8Array.of(0x0b, 0x77, 0, 0, 0, 8 << 3, 0))), null);
	assert.equal(await inspectLegacyAudioImportFormat(file('Short.eac3', Uint8Array.of(0x0b, 0x77, 0, 0x7f, 0x34, 16 << 3, 0))), null);
	assert.equal(await inspectLegacyAudioImportFormat(file('Reserved.eac3', Uint8Array.of(0x0b, 0x77, 0xc0, 0x7f, 0x34, 16 << 3, 0), new Uint8Array(249))), null);
});

test('a changing range-backed file cannot qualify a partial header', async () => {
	class TruncatedSelection extends File {
		override slice(start = 0, end = this.size): Blob {
			return super.slice(start, end - 1);
		}
	}
	await assert.rejects(inspectLegacyAudioImportFormat(new TruncatedSelection([layerOneFrame()], 'short.mp1')), /incomplete header/u);
});

test('desktop DTS proof reads bounded ranges and accepts both 16-bit byte orders', async () => {
	const reference = new Uint8Array(await nativeDtsFixture().arrayBuffer());
	let largestRange = 0;
	class ProbedDts extends File {
		override slice(start = 0, end = this.size): Blob {
			largestRange = Math.max(largestRange, end - start);
			return super.slice(start, end);
		}
	}
	const big = new ProbedDts(Array.from({ length: 32 }, () => reference), 'Core.dts');
	assert.equal(await inspectLegacyAudioImportFormat(big, { desktop: true }), 'dts');
	assert.ok(largestRange <= 256 * 1024, `Read ${largestRange} bytes at once.`);
	for (let offset = 0; offset < reference.length; offset += 2) {
		[reference[offset], reference[offset + 1]] = [reference[offset + 1]!, reference[offset]!];
	}
	assert.equal(await inspectLegacyAudioImportFormat(file('LittleEndian.dts', reference), { desktop: true }), 'dts');
	assert.equal(await inspectLegacyAudioImportFormat(file('Incomplete.dts', reference.subarray(0, -2)), { desktop: true }), null);
});

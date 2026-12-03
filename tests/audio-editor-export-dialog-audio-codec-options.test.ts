/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { browserAudioCapabilities } from '../src/common/editor/browser-audio-export-capabilities.ts';
import { validateProfile } from '../src/common/editor/browser-dedicated-audio-profiles.ts';
import { normalizeMediaExportSettings } from '../src/common/editor/media-export.js';
import { createExportDialogInitialSettings } from '../src/common/editor/ui/export-dialog-initial-settings.ts';
import { createExportDialogRequest } from '../src/common/editor/ui/export-dialog-model.js';
import { changeExportDialogSampleFormat, exportDialogSampleFormatForHeader } from '../src/common/editor/ui/export-dialog-format-options.ts';
import {
	constrainExportDialogSampleRate,
	exportDialogBitRateOptions,
	exportDialogBitRateSelectionReason,
	exportDialogCompressionLevels,
	exportDialogDefaultSampleFormat,
	exportDialogMaximumAudioSampleRate,
	exportDialogMetadata,
	exportDialogMetadataAvailable,
	exportDialogMp3BitRateModeOptions,
	exportDialogMp3QualityKey,
	exportDialogMp3QualityOptions,
	exportDialogOpusVbrModeOptions,
	exportDialogOutputChannelCount,
	exportDialogSampleFormats,
	exportDialogSampleRateSuggestions,
	exportDialogVorbisQualityOptions,
	normalizeExportDialogAudioSettings,
} from '../src/common/editor/ui/export-dialog-audio-codec-options.ts';

test('legacy audio export options match the available bundled profiles on web and desktop', () => {
	const capabilities = browserAudioCapabilities(false);
	for (const [format, extension, sampleRate, channelCount] of [
		['eac3', 'eac3', 48_000, 6], ['mlp', 'mlp', 96_000, 2],
		['truehd', 'thd', 48_000, 2], ['dts', 'dts', 48_000, 6],
		['aptx', 'aptx', 48_000, 2], ['aptx-hd', 'aptxhd', 48_000, 2],
		['g722', 'g722', 16_000, 1], ['g723-1', 'g723', 8_000, 1],
		['g726', 'g726', 8_000, 1], ['g726le', 'g726le', 8_000, 1], ['aac-adts', 'aac', 44_100, 2],
		['g711-alaw', 'wav', 8_000, 1], ['g711-mulaw', 'wav', 8_000, 1],
		['mp2-lsf', 'mp2', 22_050, 2],
		['amr-nb', 'amr', 8_000, 1], ['amr-wb', 'awb', 16_000, 1],
	] as const) {
		assert.equal(capabilities.formats[format]?.available, true, format);
		for (const desktop of [false, true]) {
			const dialog = normalizeExportDialogAudioSettings({
				format, sampleRate: String(sampleRate), channelMapping: 'preserve', dither: 'none',
			}, desktop, channelCount);
			const admitted = normalizeMediaExportSettings(format, { ...dialog, inputChannelCount: channelCount });
			assert.equal(admitted.extension, extension);
			assert.equal(admitted.sampleRate, sampleRate);
			assert.equal(admitted.channelCount, channelCount);
			assert.equal(exportDialogMetadataAvailable(format, desktop), false);
		}
	}
	assert.deepEqual(exportDialogSampleRateSuggestions(48_000, 44_100, 'aptx', true), [48_000]);
	assert.deepEqual(exportDialogBitRateOptions('aac-adts', false, 44_100, 2).map(({ value }) => value), ['64', '96', '128', '160', '192']);
	assert.equal(normalizeExportDialogAudioSettings({ format: 'g722', sampleRate: '48000', channelMapping: 'stereo' }, false, 6).channelMapping, 'mono');
	assert.equal(normalizeExportDialogAudioSettings({ format: 'aptx-hd', sampleRate: '44100', channelMapping: 'preserve' }, true, 6).channelMapping, 'stereo');
	assert.throws(() => normalizeMediaExportSettings('aptx', { inputChannelCount: 2, sampleRate: 44_100 }));
	assert.throws(() => normalizeMediaExportSettings('dts', { inputChannelCount: 4, sampleRate: 48_000, channelMapping: 'preserve' }));
});

test('desktop dialog audio choices stay inside the main-process contract', () => {
	assert.equal(exportDialogBitRateOptions('opus', true).some(({ value }) => value === '320'), false);
	assert.equal(exportDialogBitRateOptions('opus', false).some(({ value }) => value === '320'), false);
	assert.equal(exportDialogBitRateOptions('mp3', true, 8_000).some(({ value }) => value === '80'), false);
	assert.equal(exportDialogBitRateOptions('mp3', true, 8_000).some(({ value }) => value === '64'), true);
	assert.equal(exportDialogBitRateOptions('aac-m4a', true, 8_000, 1).some(({ value }) => value === '64'), false);
	assert.equal(exportDialogBitRateOptions('aac-m4a', true, 8_000, 2).some(({ value }) => value === '96'), true);
	const lowRateAac = exportDialogBitRateOptions('aac-m4a', true, 8_000, 1);
	assert.match(exportDialogBitRateSelectionReason('aac-m4a', 320, lowRateAac, true) ?? '', /would be changed/iu);
	assert.equal(exportDialogBitRateSelectionReason('aac-m4a', 48, lowRateAac, true), null);
	assert.equal(exportDialogVorbisQualityOptions(true).some(({ value }) => value === '-1'), false);
	assert.equal(exportDialogVorbisQualityOptions(false).some(({ value }) => value === '-1'), false);
	assert.equal(exportDialogMaximumAudioSampleRate('opus', true), 48_000);
	assert.equal(exportDialogMaximumAudioSampleRate('aac-m4a', true), 96_000);
	assert.equal(exportDialogMaximumAudioSampleRate('opus', false), 48_000);
	assert.deepEqual(exportDialogSampleFormats('flac', false), ['int24']);
	assert.deepEqual(exportDialogSampleFormats('wavpack', false), ['float32']);
	assert.equal(exportDialogDefaultSampleFormat('bwf', false, 'int16'), 'int24');
	assert.equal(exportDialogDefaultSampleFormat('aif', false, 'int16'), 'int24');
	assert.equal(exportDialogDefaultSampleFormat('wavpack', false, 'int24'), 'float32');
	assert.equal(exportDialogDefaultSampleFormat('video-mp4', false, 'int24'), 'int24');
	assert.deepEqual(exportDialogCompressionLevels('wavpack', false), [2]);
});

test('legacy exports keep the custom channel editor reachable before the matrix is ready', () => {
	for (const [format, customChannelCount] of [['g722', 1], ['aptx', 2], ['eac3', 6]] as const) {
		const selected = normalizeExportDialogAudioSettings({
			format, sampleRate: '48000', channelMapping: 'custom', channelMatrix: '',
		}, false, 6);
		assert.equal(selected.channelMapping, 'custom', format);
		assert.equal(exportDialogOutputChannelCount(selected, 6), null);
		const channels = Array.from({ length: customChannelCount }, (_, index) => index);
		const preset = normalizeExportDialogAudioSettings({ ...selected, channelMapping: channels }, true, 6);
		assert.equal(preset.channelMapping, 'custom');
		assert.equal(exportDialogOutputChannelCount(preset, 6), customChannelCount);
	}
});

test('switching a WAV to G.711 and back keeps the original PCM rendering settings', () => {
	for (const desktop of [false, true]) {
		const pcm = { format: 'wav', sampleRate: '96000', channelMapping: 'stereo', dither: 'triangular' };
		const alaw = changeExportDialogSampleFormat(pcm, 'g711-alaw', desktop, 2);
		assert.equal(alaw.sampleRate, '8000');
		assert.equal(alaw.channelMapping, 'mono');
		const mulaw = changeExportDialogSampleFormat(alaw, 'g711-mulaw', desktop, 2);
		const restored = changeExportDialogSampleFormat(mulaw, 'int16', desktop, 2);
		assert.equal(restored.format, 'wav');
		assert.equal(restored.sampleFormat, 'int16');
		assert.equal(restored.sampleRate, '96000');
		assert.equal(restored.channelMapping, 'stereo');
		assert.equal(restored.dither, 'triangular');
	}
});

test('changing the uncompressed header keeps a compatible encoding selection', () => {
	assert.equal(exportDialogSampleFormatForHeader('aiff', { format: 'wav', sampleFormat: 'int32' }, false), 'int32');
	assert.equal(exportDialogSampleFormatForHeader('bwf', { format: 'wav', sampleFormat: 'int16' }, true), 'int16');
	assert.equal(exportDialogSampleFormatForHeader('aiff', { format: 'wav', sampleFormat: 'float64' }, false), 'int24');
	assert.equal(exportDialogSampleFormatForHeader('wav', { format: 'flac', sampleFormat: 'int16' }, true), 'int24');
});

test('fixed-channel legacy codecs preserve an admitted Preserve channels selection', () => {
	for (const [format, inputChannels] of [['g722', 1], ['aptx', 2]] as const) {
		assert.equal(normalizeExportDialogAudioSettings({
			format, sampleRate: '48000', channelMapping: 'preserve',
		}, false, inputChannels).channelMapping, 'preserve');
	}
});

test('native PCM headers constrain invalid and empty sample rates when editing ends', () => {
	for (const format of ['wav', 'bwf', 'bw64', 'aiff']) {
		for (const desktop of [false, true]) {
			assert.equal(normalizeExportDialogAudioSettings({ format, sampleRate: '' }, desktop).sampleRate, '48000');
			assert.equal(normalizeExportDialogAudioSettings({ format, sampleRate: '96000.2' }, desktop).sampleRate, '96000');
			assert.equal(normalizeExportDialogAudioSettings({ format, sampleRate: '400000' }, desktop).sampleRate, '384000');
		}
	}
});

test('desktop AAC-LC lowers a default bitrate when the chosen audio clock cannot carry it', () => {
	const options = { format: 'aac-m4a', sampleRate: '8000', bitRate: '192', channelMapping: 'preserve' };
	assert.equal(normalizeExportDialogAudioSettings(options, true, 1).bitRate, '48');
	assert.equal(normalizeExportDialogAudioSettings(options, true, 2).bitRate, '96');
	assert.equal(normalizeExportDialogAudioSettings({ ...options, bitRate: '32' }, true, 1).bitRate, '32');
});

test('desktop MP3 keeps the active average and constant rates inside the selected MPEG audio profile', () => {
	const options = { format: 'mp3', sampleRate: '8000', channelMapping: 'mono', bitRate: '192', averageBitRate: '128' };
	const constant = normalizeExportDialogAudioSettings({ ...options, bitRateMode: 'constant' }, true);
	assert.equal(constant.bitRate, '64');
	assert.equal(constant.averageBitRate, '128');
	const average = normalizeExportDialogAudioSettings({ ...options, bitRateMode: 'average' }, true);
	assert.equal(average.averageBitRate, '64');
	assert.equal(average.bitRate, '192');
});

test('desktop AC-3 offers its admitted channel layouts and maps unsupported defaults', () => {
	const options = { format: 'ac3', sampleRate: '48000', channelMapping: 'preserve' };
	assert.equal(normalizeExportDialogAudioSettings(options, true, 6).channelMapping, 'preserve');
	assert.equal(normalizeExportDialogAudioSettings(options, true, 4).channelMapping, 'stereo');
	assert.equal(normalizeExportDialogAudioSettings({ ...options, channelMapping: 'custom' }, true, 4).channelMapping, 'custom');
	assert.equal(exportDialogMetadataAvailable('ac3', true), false);
});

test('format changes and suggestions respect the selected surface bound', () => {
	assert.equal(constrainExportDialogSampleRate('384000', 'flac', true), '192000');
	assert.equal(constrainExportDialogSampleRate('44100', 'opus', true), '48000');
	assert.equal(constrainExportDialogSampleRate('192000', 'aac-m4a', true), '96000');
	assert.equal(constrainExportDialogSampleRate('384000', 'wav', true), '384000');
	assert.equal(constrainExportDialogSampleRate('', 'opus', true), '48000');
	assert.equal(constrainExportDialogSampleRate('44100', 'opus', false), '48000');
	assert.equal(constrainExportDialogSampleRate('40000', 'mp3', false), '44100');
	assert.equal(exportDialogSampleRateSuggestions(192_000, 384_000).includes(384_000), false);
	assert.equal(exportDialogSampleRateSuggestions(384_000, 384_000).includes(384_000), true);
	assert.equal(exportDialogSampleRateSuggestions(48_000, 44_100, 'opus', true).includes(44_100), false);
	assert.equal(exportDialogSampleRateSuggestions(48_000, 44_100, 'opus', true).includes(48_000), true);
	assert.deepEqual(exportDialogSampleRateSuggestions(48_000, 44_100, 'opus', false), [48_000]);
});

test('browser codec options and stale settings stay inside dedicated profiles', () => {
	assert.deepEqual(exportDialogBitRateOptions('mp2', false, 48_000, 1).map(({ value }) => value), [
		'32', '48', '56', '64', '80', '96', '112', '128', '160', '192',
	]);
	assert.deepEqual(exportDialogBitRateOptions('mp2', false, 48_000, 2).map(({ value }) => value), [
		'64', '96', '112', '128', '160', '192', '224', '256', '320', '384',
	]);
	assert.deepEqual(normalizeExportDialogAudioSettings({
		format: 'opus', sampleRate: '44100', bitRate: '320', channelMapping: 'preserve',
	}, false, 6), {
		format: 'opus', sampleRate: '48000', bitRate: '256', channelMapping: 'stereo',
		vbrMode: 'on',
	});
	assert.deepEqual(normalizeExportDialogAudioSettings({
		format: 'ogg-vorbis', sampleRate: '384000', quality: '-1',
		channelMapping: 'custom', channelMatrix: JSON.stringify({ channels: [0, 1, 0] }),
	}, false, 6), {
		format: 'ogg-vorbis', sampleRate: '192000', quality: '0',
		channelMapping: 'stereo', channelMatrix: JSON.stringify({ channels: [0, 1, 0] }),
	});
	assert.equal(normalizeExportDialogAudioSettings({
		format: 'flac', sampleRate: '-1', compressionLevel: '99', channelMapping: 'preserve',
	}, false, 6).compressionLevel, '8');
	assert.equal(normalizeExportDialogAudioSettings({
		format: 'wavpack', sampleRate: '48000.6', compressionLevel: '5', channelMapping: 'preserve',
	}, false, 6).compressionLevel, '2');
	assert.deepEqual(normalizeExportDialogAudioSettings({
		format: 'mp2', sampleRate: '48000', bitRate: '384', channelMapping: 'mono',
	}, false, 6), {
		format: 'mp2', sampleRate: '48000', bitRate: '192', channelMapping: 'mono',
	});
	const desktopSettings = { format: 'opus', sampleRate: '44100', bitRate: '320', channelMapping: 'preserve' };
	assert.strictEqual(normalizeExportDialogAudioSettings(desktopSettings, true, 6), desktopSettings);
});

test('browser export preserves every admitted low Opus and MP2 bitrate through request normalization', () => {
	assert.deepEqual(exportDialogBitRateOptions('opus', false).map(({ value }) => value), [
		'16', '24', '32', '48', '64', '80', '96', '112', '128', '160', '192', '256',
	]);
	for (const [format, channelCount] of [['opus', 1], ['opus', 2], ['mp2', 1], ['mp2', 2]] as const) {
		for (const { value } of exportDialogBitRateOptions(format, false, 48_000, channelCount)) {
			const dialog = normalizeExportDialogAudioSettings({
				format, sampleRate: '48000', bitRate: value,
				channelMapping: channelCount === 1 ? 'mono' : 'stereo',
			}, false, channelCount);
			assert.equal(dialog.bitRate, value, `${format}:${channelCount}:${value}`);
			const settings = normalizeMediaExportSettings(format, {
				...dialog, inputChannelCount: channelCount,
			});
			const bitRate: unknown = Reflect.get(settings, 'bitRate');
			assert.ok(typeof bitRate === 'number');
			assert.equal(bitRate, Number(value));
			validateProfile(format, { frameCount: 1024, channelCount, sampleRate: 48_000 }, {
				bitrateKbps: bitRate,
				...(format === 'opus' ? { vbrMode: 1 } : {}),
			});
		}
	}
});

test('WavPack dialog choices and legacy presets describe the float32 output on both surfaces', () => {
	for (const desktop of [false, true]) {
		assert.deepEqual(exportDialogSampleFormats('wavpack', desktop), ['float32']);
		assert.equal(exportDialogDefaultSampleFormat('wavpack', desktop, 'int24'), 'float32');
		for (const sampleFormat of ['int16', 'int24', 'int32', 'float32']) {
			const settings = normalizeExportDialogAudioSettings({
				...createExportDialogInitialSettings({ sampleRate: 48_000 }),
				format: 'wavpack', sampleFormat, dither: 'triangular-highpass',
			}, desktop);
			assert.equal(settings.sampleFormat, 'float32');
			assert.equal(settings.dither, 'none');
			const request = createExportDialogRequest(settings, { desktop });
			assert.equal(request.sampleFormat, 'float32');
			assert.equal(request.bitDepth, 32);
			assert.equal(request.floatingPoint, true);
			assert.equal(request.dither, 'none');
		}
		const current = { format: 'wavpack', sampleFormat: 'float32', dither: 'none', sampleRate: '48000', compressionLevel: '2' };
		assert.strictEqual(normalizeExportDialogAudioSettings(current, desktop), current);
	}
});

test('browser codec channel projection recognizes custom mappings without admitting surround', () => {
	assert.equal(exportDialogOutputChannelCount({ channelMapping: 'preserve' }, 6), 6);
	assert.equal(exportDialogOutputChannelCount({ channelMapping: 'mono' }, 6), 1);
	assert.equal(exportDialogOutputChannelCount({ channelMapping: 'stereo' }, 6), 2);
	assert.equal(exportDialogOutputChannelCount({
		channelMapping: 'custom', channelMatrix: JSON.stringify({ channels: [0, 1] }),
	}, 6), 2);
	assert.equal(exportDialogOutputChannelCount({ channelMapping: { channels: [0, 1, 0] } }, 6), 3);
	assert.equal(normalizeExportDialogAudioSettings({
		format: 'opus', sampleRate: '48000', bitRate: '160', channelMapping: { channels: [0, 1] },
	}, false, 6).channelMapping, 'custom');
});

test('browser compressed splits preserve admissible mono layouts and fold down surround', () => {
	for (const format of ['mp3', 'ogg-vorbis', 'opus', 'mp2']) {
		for (const mode of ['clips', 'stems']) {
			const settings = { mode, format, channelMapping: 'preserve', sampleRate: '48000' };
			assert.equal(normalizeExportDialogAudioSettings(settings, false, 1).channelMapping, 'preserve', format);
			assert.equal(normalizeExportDialogAudioSettings(settings, false, 6).channelMapping, 'stereo', format);
		}
	}
});

test('clip codec queries clear stale mix rendering controls on browser and desktop', () => {
	for (const desktop of [false, true]) {
		const settings = normalizeExportDialogAudioSettings({
			mode: 'clips', format: 'wav', channelMapping: 'preserve',
			binaural: true, loudnessNormalization: 'ebu-r128',
		}, desktop, 6);
		assert.equal(settings.binaural, false);
		assert.equal(settings.loudnessNormalization, '');
		assert.equal(exportDialogOutputChannelCount(settings, 6), 6);
	}
});

test('browser audio formats retain metadata for their container writers', () => {
	const metadata = Object.freeze({ title: 'No hidden tags' });
	for (const format of ['flac', 'mp3', 'ogg-vorbis', 'opus', 'wavpack', 'mp2']) {
		assert.equal(exportDialogMetadataAvailable(format, false), true, format);
		assert.strictEqual(exportDialogMetadata(format, false, metadata), metadata, format);
		assert.equal(exportDialogMetadataAvailable(format, true), true, `${format}:desktop`);
		assert.strictEqual(exportDialogMetadata(format, true, metadata), metadata, `${format}:desktop`);
	}
	assert.equal(exportDialogMetadataAvailable('aac-m4a', false), true);
	assert.strictEqual(exportDialogMetadata('aac-m4a', false, metadata), metadata);
});

const MP3_COPY = Object.freeze({
	bitRateModePreset: 'Preset', bitRateModeVariable: 'Variable',
	bitRateModeAverage: 'Average', bitRateModeConstant: 'Constant',
	mp3PresetExcessive: 'Excessive, 320 kbps', mp3PresetExtreme: 'Extreme, 220-260 kbps',
	mp3PresetStandard: 'Standard, 170-210 kbps', mp3PresetMedium: 'Medium, 145-185 kbps',
	mp3VariableBest: '220-260 kbps (Best Quality)', mp3VariableSmallest: '45-85 kbps (Smaller files)',
});

test("the MP3 rows are Audacity's four modes and their own quality lists", () => {
	assert.deepEqual(exportDialogMp3BitRateModeOptions(MP3_COPY), [
		{ value: 'preset', label: 'Preset' },
		{ value: 'variable', label: 'Variable' },
		{ value: 'average', label: 'Average' },
		{ value: 'constant', label: 'Constant' },
	]);

	assert.deepEqual(exportDialogMp3QualityOptions('preset', MP3_COPY, false).map(({ label }) => label), [
		'Excessive, 320 kbps', 'Extreme, 220-260 kbps',
		'Standard, 170-210 kbps', 'Medium, 145-185 kbps',
	]);

	const variable = exportDialogMp3QualityOptions('variable', MP3_COPY, false);
	assert.equal(variable.length, 10);
	assert.deepEqual(variable[0], { value: '0', label: '220-260 kbps (Best Quality)' });
	assert.deepEqual(variable[4], { value: '4', label: '145-185 kbps' });
	assert.deepEqual(variable[9], { value: '9', label: '45-85 kbps (Smaller files)' });

	/* Average and constant reuse the admitted kbps list for the current tuple. */
	for (const mode of ['average', 'constant']) {
		const rates = exportDialogMp3QualityOptions(mode, MP3_COPY, false, 44_100, 2);
		assert.deepEqual(rates[0], { value: '64', label: '64 kbps' });
		assert.equal(rates.at(-1)?.value, '320');
	}
	/* The reviewed profile refuses the lowest rates at the wider tuples. */
	assert.equal(
		exportDialogMp3QualityOptions('constant', MP3_COPY, false, 44_100, 1)[0]?.value, '56',
	);
	assert.equal(
		exportDialogMp3QualityOptions('constant', MP3_COPY, false, 32_000, 1)[0]?.value, '40',
	);

	assert.equal(exportDialogMp3QualityKey('preset'), 'bitRatePreset');
	assert.equal(exportDialogMp3QualityKey('variable'), 'vbrQuality');
	assert.equal(exportDialogMp3QualityKey('average'), 'averageBitRate');
	assert.equal(exportDialogMp3QualityKey('constant'), 'bitRate');
});

test('stale MP3 dialog settings are pulled back into their own rows', () => {
	const normalized = normalizeExportDialogAudioSettings({
		format: 'mp3', sampleRate: '44100', channelMapping: 'stereo',
		bitRateMode: 'insane', bitRatePreset: '9', vbrQuality: '-3', bitRate: '17',
		averageBitRate: '1000',
	}, false);
	assert.equal(normalized.bitRateMode, 'preset');
	assert.equal(normalized.bitRatePreset, '3');
	assert.equal(normalized.vbrQuality, '0');
	assert.equal(normalized.bitRate, '64');
	assert.equal(normalized.averageBitRate, '320');
});

test("the Opus rows are Audacity's three VBR modes", () => {
	const copy = { vbrModeOff: 'Off', vbrModeOn: 'On', vbrModeConstrained: 'Constrained' };
	assert.deepEqual(exportDialogOpusVbrModeOptions(copy), [
		{ value: 'off', label: 'Off' },
		{ value: 'on', label: 'On' },
		{ value: 'constrained', label: 'Constrained' },
	]);

	/* A stale mode falls back to Audacity's default rather than reaching the codec. */
	const normalized = normalizeExportDialogAudioSettings({
		format: 'opus', sampleRate: '48000', channelMapping: 'stereo', vbrMode: 'auto',
	}, false);
	assert.equal(normalized.vbrMode, 'on');
	assert.equal(normalizeExportDialogAudioSettings({
		format: 'opus', sampleRate: '48000', channelMapping: 'stereo', vbrMode: 'constrained',
	}, false).vbrMode, 'constrained');
});

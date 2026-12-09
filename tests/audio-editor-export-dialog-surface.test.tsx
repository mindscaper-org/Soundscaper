/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';

import { ENGLISH_COPY } from '../src/common/i18n/catalogs.js';
import { elementByTag, mountedExportDialog } from './helpers/audio-editor-export-dialog-fixture.ts';
import { reactProps } from './helpers/react-test-dom.ts';

test('changing encoder quality leaves a portrait delivery preview in place', async () => {
	const fixture = await mountedExportDialog({ video: true, productId: 'framescaper' });
	try {
		await fixture.chooseFormat('MP4 video');
		await fixture.chooseField('deliveryTarget', 'Vertical 1080x1920');
		const portrait = fixture.previewCanvases.at(-1);
		assert.ok(portrait && typeof portrait === 'object');
		assert.deepEqual(Reflect.get(portrait, 'size'), { width: 1080, height: 1920 });
		const before = fixture.previewCanvases.length;

		await fixture.chooseField('videoQuality', ENGLISH_COPY.videoQualityHigh!);
		assert.equal(fixture.previewCanvases.length, before, 'encoder quality does not invalidate the picture');

		await fixture.chooseField('canvasFit', ENGLISH_COPY.videoCanvasFitContain!);
		assert.deepEqual(fixture.previewCanvases.slice(before), [{ ...portrait, fit: 'contain' }]);
		await fixture.startExport();
		assert.equal(fixture.requests.at(-1)?.quality, 'high');
	} finally {
		await fixture.unmount();
	}
	assert.equal(fixture.previewCanvases.at(-1), null);
});

test('clearing both canvas dimensions returns a delivery target to automatic size', async () => {
	const fixture = await mountedExportDialog({ video: true, productId: 'framescaper' });
	try {
		await fixture.chooseFormat('MP4 video');
		await fixture.chooseField('deliveryTarget', 'Vertical 1080x1920');
		for (const label of [ENGLISH_COPY.videoCanvasWidth, ENGLISH_COPY.videoCanvasHeight]) {
			const input = fixture.dom.one(`[aria-label="${label}"]`);
			assert.equal(input.tagName, 'INPUT');
			await act(async () => reactProps(input).onChange({ currentTarget: { value: '' } }));
		}

		assert.deepEqual(fixture.previewCanvases.at(-1), { fit: 'cover' });
		await fixture.startExport();
		assert.equal(fixture.requests.at(-1)?.deliveryTarget, 'web-vertical-1080');
		assert.deepEqual(fixture.requests.at(-1)?.canvas, { fit: 'cover' });

		await fixture.chooseField('deliveryTarget', 'Web 1080p');
		assert.deepEqual(fixture.previewCanvases.at(-1), { size: { width: 1920, height: 1080 } });
	} finally {
		await fixture.unmount();
	}
});

test('WAV sample format switches between G.711 and PCM requests', async () => {
	const fixture = await mountedExportDialog();
	try {
		await fixture.chooseField('bitDepth', 'G.711 A-law');
		await fixture.startExport();
		assert.equal(fixture.requests[0]?.format, 'g711-alaw');
		assert.equal(fixture.requests[0]?.channelMapping, 'mono');
		assert.equal(fixture.requests[0]?.sampleRate, 8_000);
		assert.equal(fixture.dom.find('[data-export-field="dither"]'), null);

		await fixture.chooseField('bitDepth', 'G.711 μ-law');
		await fixture.startExport();
		assert.equal(fixture.requests[1]?.format, 'g711-mulaw');

		await fixture.chooseField('bitDepth', '16-bit PCM');
		await fixture.startExport();
		assert.equal(fixture.requests[2]?.format, 'wav');
		assert.equal(fixture.requests[2]?.sampleFormat, 'int16');
		assert.ok(fixture.dom.find('[data-export-field="dither"]'));
	} finally {
		await fixture.unmount();
	}
});

test('MP2 and AAC mode selections build requests for the chosen encoding', async () => {
	const fixture = await mountedExportDialog();
	try {
		await fixture.chooseFormat('MP2');
		assert.deepEqual(await fixture.fieldOptionLabels('codecMode'), ['MPEG-1', 'MPEG-2']);
		await fixture.startExport();
		assert.equal(fixture.requests[0]?.format, 'mp2');
		assert.equal(fixture.requests[0]?.sampleRate, 48_000);
		await fixture.chooseField('codecMode', 'MPEG-2');
		await fixture.startExport();
		assert.equal(fixture.requests[1]?.format, 'mp2-lsf');
		assert.equal(fixture.requests[1]?.sampleRate, 24_000);
		assert.equal(fixture.requests[1]?.bitRate, 96);
		await fixture.chooseField('codecMode', 'MPEG-1');
		await fixture.startExport();
		assert.equal(fixture.requests[2]?.format, 'mp2');
		assert.equal(fixture.requests[2]?.sampleRate, 32_000);

		await fixture.chooseFormat('AAC');
		assert.deepEqual(await fixture.fieldOptionLabels('codecMode'), ['AAC-LC / M4A', 'AAC-LC / ADTS']);
		await fixture.startExport();
		assert.equal(fixture.requests[3]?.format, 'aac-m4a');
		await fixture.chooseField('codecMode', 'AAC-LC / ADTS');
		await fixture.startExport();
		assert.equal(fixture.requests[4]?.format, 'aac-adts');
		assert.equal(fixture.requests[4]?.bitRate, 128);
	} finally {
		await fixture.unmount();
	}
});

test('the export dialog displays a scoped codec label from the translation preview', async () => {
	const fixture = await mountedExportDialog({ copy: { 'ui.exportCodecOptions.exportAacMode': 'Mode AAC' } });
	try {
		await fixture.chooseFormat('AAC');
		const field = elementByTag(fixture.dom.one('[data-export-field="codecMode"]'), 'button');
		assert.equal(field.getAttribute('aria-label'), 'Mode AAC: AAC-LC / M4A');
	} finally {
		await fixture.unmount();
	}
});

test('Telephony offers the G-series codecs and keeps G.711 reachable under WAV', async () => {
	const fixture = await mountedExportDialog();
	try {
		await fixture.chooseFormat('Telephony');
		assert.deepEqual(await fixture.fieldOptionLabels('codecMode'), [
			'G.711 A-law', 'G.711 μ-law', 'G.722', 'G.723.1', 'G.726 (big-endian)', 'G.726 (little-endian)',
		]);
		await fixture.chooseField('codecMode', 'G.711 A-law');
		assert.equal(elementByTag(fixture.dom.one('[data-export-field="format"]'), 'button')
			.getAttribute('aria-label'), 'Format: Telephony');
		assert.equal(fixture.dom.find('[data-export-field="bitDepth"]'), null);
		await fixture.startExport();
		assert.equal(fixture.requests[0]?.format, 'g711-alaw');
		assert.equal(fixture.requests[0]?.sampleRate, 8_000);

		await fixture.chooseField('codecMode', 'G.726 (little-endian)');
		await fixture.startExport();
		assert.equal(fixture.requests[1]?.format, 'g726le');
		await fixture.chooseFormat('Uncompressed audio');
		await fixture.chooseField('audioHeader', 'WAV');
		await fixture.chooseField('bitDepth', 'G.711 μ-law');
		assert.equal(fixture.dom.find('[data-export-field="codecMode"]'), null);
		await fixture.startExport();
		assert.equal(fixture.requests[2]?.format, 'g711-mulaw');
	} finally {
		await fixture.unmount();
	}
});

test('AMR mode switches between mono narrowband and wideband export', async () => {
	const fixture = await mountedExportDialog();
	try {
		await fixture.chooseFormat('AMR');
		assert.deepEqual(await fixture.fieldOptionLabels('codecMode'), ['AMR-NB', 'AMR-WB']);
		await fixture.startExport();
		assert.equal(fixture.requests[0]?.format, 'amr-nb');
		assert.equal(fixture.requests[0]?.sampleRate, 8_000);
		assert.equal(fixture.requests[0]?.channelMapping, 'mono');
		assert.equal(fixture.requests[0]?.bitRate, 12.2);

		await fixture.chooseField('codecMode', 'AMR-WB');
		assert.equal(elementByTag(fixture.dom.one('[data-export-field="format"]'), 'button')
			.getAttribute('aria-label'), 'Format: AMR');
		await fixture.startExport();
		assert.equal(fixture.requests[1]?.format, 'amr-wb');
		assert.equal(fixture.requests[1]?.sampleRate, 16_000);
		assert.equal(fixture.requests[1]?.channelMapping, 'mono');
		assert.equal(fixture.requests[1]?.bitRate, 23.85);
	} finally {
		await fixture.unmount();
	}
});

test('the dialog asks what is delivered once, and the answer states both form and span', async () => {
	const fixture = await mountedExportDialog();
	try {
		await fixture.chooseOutput(ENGLISH_COPY.exportOutputStems);
		await fixture.startExport();
		assert.equal(fixture.requests[0]?.mode, 'stems');
		assert.equal(fixture.requests[0]?.range, 'project');

		await fixture.chooseOutput(ENGLISH_COPY.exportOutputChapters);
		await fixture.startExport();
		assert.equal(fixture.requests[1]?.mode, 'chapters');
		assert.equal(fixture.requests[1]?.chapterSource, 'labels');
		assert.equal(fixture.requests[1]?.range, 'project');

		await fixture.chooseOutput(ENGLISH_COPY.exportOutputLoop);
		await fixture.startExport();
		assert.equal(fixture.requests[2]?.mode, 'mix');
		assert.equal(fixture.requests[2]?.range, 'loop');

		await fixture.chooseOutput(ENGLISH_COPY.entireProject);
		await fixture.startExport();
		assert.equal(fixture.requests[3]?.mode, 'mix');
		assert.equal(fixture.requests[3]?.range, 'project');
	} finally {
		await fixture.unmount();
	}
});

test('Render as loop is an opt-in In/Out rendering choice and keeps appended tails off', async () => {
	const fixture = await mountedExportDialog();
	try {
		assert.equal(fixture.dom.find('[data-export-field="renderAsLoop"]'), null);
		await fixture.startExport();
		assert.equal(fixture.requests[0]?.dither, 'none');
		assert.equal(fixture.requests[0]?.includeTail, false);
		await fixture.chooseOutput(ENGLISH_COPY.exportOutputLoop);
		const row = fixture.dom.one('[data-export-field="renderAsLoop"]');
		assert.ok(row.textContent.includes('Render as loop'));
		const checkbox = row.querySelector('[role="checkbox"]');
		assert.ok(checkbox);
		assert.equal(checkbox.getAttribute('aria-checked'), 'false');
		await fixture.click(checkbox);
		await fixture.startExport();
		assert.equal(fixture.requests[1]?.renderAsLoop, true);
		assert.equal(fixture.requests[1]?.includeTail, false);
		await fixture.chooseOutput(ENGLISH_COPY.entireProject);
		assert.equal(fixture.dom.find('[data-export-field="renderAsLoop"]'), null);
		await fixture.startExport();
		assert.equal(fixture.requests[2]?.renderAsLoop, undefined);
	} finally { await fixture.unmount(); }
});

test('a project with labels and no markers is offered the label split alone', async () => {
	const fixture = await mountedExportDialog();
	try {
		assert.deepEqual(
			await fixture.outputOptionLabels(),
			[
				ENGLISH_COPY.entireProject, ENGLISH_COPY.exportOutputStems,
				ENGLISH_COPY.exportOutputClips,
				ENGLISH_COPY.exportOutputLoop, ENGLISH_COPY.exportOutputChapters,
			],
			'the label track has a label and the timeline has no marker, so only the label split is deliverable',
		);
	} finally {
		await fixture.unmount();
	}
});

test('a project with no labels is not offered a chapter split', async () => {
	const fixture = await mountedExportDialog({ labels: [] });
	try {
		assert.deepEqual(
			await fixture.outputOptionLabels(),
			[ENGLISH_COPY.entireProject, ENGLISH_COPY.exportOutputStems, ENGLISH_COPY.exportOutputClips, ENGLISH_COPY.exportOutputLoop],
			'the loop is enabled and there is no selection, so only those four are deliverable',
		);
	} finally {
		await fixture.unmount();
	}
});

test('a project with no labels reads why the chapter split is greyed out', async () => {
	const fixture = await mountedExportDialog({ labels: [] });
	try {
		assert.equal(fixture.noLabelsHint(), ENGLISH_COPY.exportOutputNoLabels);
	} finally {
		await fixture.unmount();
	}
});

test('a single-file delivery does not blame the labels for refusing a chapter split', async () => {
	const fixture = await mountedExportDialog();
	try {
		assert.equal(fixture.noLabelsHint(), null, 'the project already carries a label');

		await fixture.chooseFormat('Uncompressed audio');
		await fixture.chooseField('audioHeader', 'BW64 / ADM');
		assert.deepEqual(
			await fixture.outputOptionLabels(),
			[ENGLISH_COPY.entireProject, ENGLISH_COPY.exportOutputLoop],
			'BW64 carries one programme, so neither the stems nor the chapter split is offered',
		);
		assert.equal(
			fixture.noLabelsHint(),
			null,
			'the format refuses the split whatever the labels say, so adding one would not help',
		);
	} finally {
		await fixture.unmount();
	}
});

test('the channel choice is radio buttons, and only a custom one opens the mapping editor', async () => {
	const fixture = await mountedExportDialog();
	try {
		assert.deepEqual(fixture.channelOptionLabels(), [
			ENGLISH_COPY.preserveChannels, ENGLISH_COPY.mono, ENGLISH_COPY.stereo, ENGLISH_COPY.customChannelMapping,
		]);
		assert.equal(fixture.editMappingButton().hasAttribute('disabled'), true);

		await fixture.chooseChannels('mono');
		await fixture.startExport();
		assert.equal(fixture.requests[0]?.channelMapping, 'mono');
		assert.equal(fixture.editMappingButton().hasAttribute('disabled'), true);

		await fixture.chooseChannels('custom');
		assert.equal(fixture.editMappingButton().hasAttribute('disabled'), false);
	} finally {
		await fixture.unmount();
	}
});

for (const productId of ['soundscaper', 'framescaper']) {
	test(`${productId} delivers clips from the existing export output choice`, async () => {
		const fixture = await mountedExportDialog({ productId, video: productId === 'framescaper' });
		try {
			await fixture.chooseField('loudnessNormalization', ENGLISH_COPY.loudnessNormalizationR128);
			await fixture.chooseOutput(ENGLISH_COPY.exportOutputClips);
			assert.deepEqual(fixture.sectionFields()[ENGLISH_COPY.renderingSection], ['dither']);
			await fixture.startExport();
			assert.equal(fixture.requests[0]?.mode, 'clips');
			assert.equal(fixture.requests[0]?.range, 'project');
			assert.equal(fixture.requests[0]?.includeTail, false);
			assert.equal(Object.hasOwn(fixture.requests[0] ?? {}, 'loudnessNormalization'), false);
			if (productId === 'framescaper') {
				await fixture.chooseFormat(ENGLISH_COPY.videoExportMp4);
				assert.equal((await fixture.outputOptionLabels()).includes(ENGLISH_COPY.exportOutputClips), false);
			}
		} finally {
			await fixture.unmount();
		}
	});
}

test('removing the last audio clip retires a clips choice even when video remains', async () => {
	const fixture = await mountedExportDialog({ video: true });
	try {
		await fixture.chooseOutput(ENGLISH_COPY.exportOutputClips);
		await fixture.removeAudioClips();
		await fixture.startExport();
		assert.equal(fixture.requests[0]?.mode, 'mix');
		assert.equal((await fixture.outputOptionLabels()).includes(ENGLISH_COPY.exportOutputClips), false);
	} finally {
		await fixture.unmount();
	}
});

test('the mapping editor writes the checked routing into the delivered request', async () => {
	const fixture = await mountedExportDialog();
	try {
		await fixture.chooseChannels('custom');
		await fixture.click(fixture.editMappingButton());
		// The grid opens on the identity routing this project would deliver.
		assert.equal(fixture.mappingCell(0, 0).getAttribute('aria-checked'), 'true');
		assert.equal(fixture.mappingCell(1, 0).getAttribute('aria-checked'), 'false');

		await fixture.click(fixture.mappingCell(1, 0));
		await fixture.click(fixture.mappingCell(1, 1));
		await fixture.click(elementByTag(
			fixture.dom.one('[data-export-channel-mapping-action="apply"]'), 'button',
		));
		assert.equal(fixture.dom.find('[data-export-channel-mapping]'), null);

		await fixture.startExport();
		assert.deepEqual(fixture.requests[0]?.channelMapping, {
			channels: [
				{ inputs: [{ channel: 0, gain: 1 }, { channel: 1, gain: 1 }] },
				{ inputs: [] },
			],
		});
	} finally {
		await fixture.unmount();
	}
});

test('dither and loudness normalization are rendering decisions, not audio-format ones', async () => {
	const fixture = await mountedExportDialog();
	try {
		const sections = fixture.sectionFields();
		assert.deepEqual(sections[ENGLISH_COPY.audioOptionsSection], ['channelMapping', 'bitDepth', 'sampleRate', 'embedLabelChapters']);
		assert.deepEqual(sections[ENGLISH_COPY.exportSection], ['format', 'output']);
		assert.deepEqual(sections[ENGLISH_COPY.renderingSection], ['loudnessNormalization', 'dither', 'tails']);
	} finally {
		await fixture.unmount();
	}
});

test('a finished export starts its own download exactly once', async () => {
	const fixture = await mountedExportDialog();
	try {
		const link = fixture.dom.one('[data-export-download]');
		assert.equal(link.clickCount, 0);

		await fixture.publish({ url: 'blob:one', fileName: 'mix.wav' });
		assert.equal(link.clickCount, 1);
		// The same output re-rendering is not a second delivery.
		await fixture.publish({ url: 'blob:one', fileName: 'mix.wav' });
		assert.equal(link.clickCount, 1);

		await fixture.publish({ url: 'blob:two', fileName: 'mix.wav' });
		assert.equal(link.clickCount, 2);

		// A direct save writes the file itself and publishes no link to press.
		await fixture.publish({ url: null, fileName: 'mix.wav' });
		assert.equal(link.clickCount, 2);
	} finally {
		await fixture.unmount();
	}
});

test('reopening the dialog does not restart its previous download', async () => {
	const fixture = await mountedExportDialog({
		output: { url: 'blob:previous', fileName: 'mix.wav' },
	});
	try {
		const link = fixture.dom.one('[data-export-download]');
		assert.equal(link.clickCount, 0);
		assert.equal(link.getAttribute('href'), 'blob:previous');

		// An unchanged project may produce the same name and bytes. Its fresh URL,
		// not the artifact's identity, distinguishes the newly completed operation.
		await fixture.publish({ url: 'blob:next', fileName: 'mix.wav' });
		assert.equal(link.clickCount, 1);
	} finally {
		await fixture.unmount();
	}
});

test('a video format clears an audio mastering sequence selection', async () => {
	const sequenceName = 'Album side A';
	const fixture = await mountedExportDialog({
		masteringSequences: [{ id: 'sequence-a', name: sequenceName, deliverable: true }],
		video: true,
	});
	try {
		await fixture.chooseOutput(sequenceName);
		await fixture.chooseFormat(ENGLISH_COPY.videoExportMp4);
		assert.equal((await fixture.outputOptionLabels()).includes(sequenceName), false);
	} finally {
		await fixture.unmount();
	}
});

test("Opus delivery offers Audacity's VBR modes and states the chosen one", async () => {
	const fixture = await mountedExportDialog();
	try {
		await fixture.chooseFormat('Opus');
		assert.deepEqual(await fixture.fieldOptionLabels('vbrMode'), [
			ENGLISH_COPY.vbrModeOff, ENGLISH_COPY.vbrModeOn, ENGLISH_COPY.vbrModeConstrained,
		]);
		await fixture.startExport();
		/* A fresh Opus delivery takes Audacity's default of an unconstrained VBR. */
		assert.equal(fixture.requests[0]?.vbrMode, 'on');

		await fixture.chooseField('vbrMode', ENGLISH_COPY.vbrModeConstrained);
		await fixture.startExport();
		assert.equal(fixture.requests[1]?.vbrMode, 'constrained');
	} finally {
		await fixture.unmount();
	}
});

test("MP3 delivery offers Audacity's bit rate modes and follows the chosen one", async () => {
	const fixture = await mountedExportDialog();
	try {
		await fixture.chooseFormat('MP3');
		assert.deepEqual(await fixture.fieldOptionLabels('bitRateMode'), [
			ENGLISH_COPY.bitRateModePreset, ENGLISH_COPY.bitRateModeVariable,
			ENGLISH_COPY.bitRateModeAverage, ENGLISH_COPY.bitRateModeConstant,
		]);
		/* A fresh MP3 delivery is Audacity's Standard preset. */
		assert.deepEqual(await fixture.fieldOptionLabels('quality'), [
			ENGLISH_COPY.mp3PresetExcessive, ENGLISH_COPY.mp3PresetExtreme,
			ENGLISH_COPY.mp3PresetStandard, ENGLISH_COPY.mp3PresetMedium,
		]);
		await fixture.startExport();
		assert.equal(fixture.requests[0]?.bitRateMode, 'preset');
		assert.equal(fixture.requests[0]?.bitRatePreset, 2);

		await fixture.chooseField('bitRateMode', ENGLISH_COPY.bitRateModeVariable);
		const variable = await fixture.fieldOptionLabels('quality');
		assert.equal(variable.length, 10);
		assert.equal(variable[0], ENGLISH_COPY.mp3VariableBest);
		assert.equal(variable.at(-1), ENGLISH_COPY.mp3VariableSmallest);
		await fixture.chooseField('quality', '145-185 kbps');
		await fixture.startExport();
		assert.equal(fixture.requests[1]?.bitRateMode, 'variable');
		assert.equal(fixture.requests[1]?.vbrQuality, 4);

		await fixture.chooseField('bitRateMode', ENGLISH_COPY.bitRateModeConstant);
		await fixture.chooseField('quality', '256 kbps');
		await fixture.startExport();
		assert.equal(fixture.requests[2]?.bitRateMode, 'constant');
		assert.equal(fixture.requests[2]?.bitRate, 256);
		/* The variable quality the user picked is still there to come back to. */
		assert.equal(fixture.requests[2]?.vbrQuality, 4);
	} finally {
		await fixture.unmount();
	}
});

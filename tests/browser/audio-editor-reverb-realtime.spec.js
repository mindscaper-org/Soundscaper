/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	aup4NativeRichFixture, createWavFixture, expect, initSqlJs, longTone, test, writeAup4Document,
} from './audio-editor-test-fixtures.js';
import {
	addRackEffect, bootEditor, chooseDropdown, chooseFileAction,
	chooseNestedCommandAction, closeDialog, closeEffectsPanel, collectClientErrors,
	commitInput, disableNativeSavePicker, downloadBytes, importFiles,
	openEffectsForTrack, openExportDialog, readDownloadBytes, registerAudioEditorHooks, waitForEditor, waitForProjectActivation,
} from './audio-editor-test-helpers.js';
import { convolutionReverbCases, convolutionReverbProject } from '../../native/soundscaper-tracktion/tests/convolution_reverb_fixture.ts';
import { audacityReverbTailProject } from '../../native/soundscaper-tracktion/tests/multichannel_rack_fixture.ts';
import { readWavePcm } from '../helpers/read-wave-pcm.ts';
import { tracktionAudioFixtureArchive } from '../helpers/tracktion-wide-rack-archive.ts';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';
import { exportSamples } from './helpers/round2-audio-export.js';
import {
	audacityXmlAttribute, audacityXmlChildren, createAudacityXmlNode,
	decodeAudacityBinaryXml, encodeAudacityBinaryXml,
} from '../../src/common/editor/audacity-binary-xml.js';
import { readAup4Document } from '../../src/common/editor/aup4-database.js';

const EFFECT_NAME = 'Reverb (Audacity)';
const NATIVE_ID = 'Effect_Audacity_Audacity_Reverb_Built-in Effect: Reverb';
// Literal captured names/values follow Audacity 4c177d436e48c1d20f231eada44035593cb26292
// src/effects/builtin_collection/reverb/reverbeffect.h. The surrounding project
// is Audacity's committed fixture; this is not a compiled native save assertion.
const NATIVE_PARAMETERS = [
	['RoomSize', '60'], ['Delay', '5'], ['Reverberance', '35'], ['HfDamping', '40'],
	['ToneLow', '50'], ['ToneHigh', '70'], ['WetGain', '-6'], ['DryGain', '-3'],
	['StereoWidth', '75'], ['WetOnly', '1'],
];
const CONTROL_LABELS = [
	'Room size', 'Pre-delay', 'Reverberance', 'Damping', 'Tone low', 'Tone high',
	'Wet gain', 'Dry gain', 'Stereo width',
];

test.describe('Convolution Reverb realtime rack', () => {
	registerAudioEditorHooks();
	test.use({ viewport: { width: 1600, height: 1000 }, bypassCSP: true, browserCoverage: false });

	test('plays and exports both channels of a mono clip Reverb through a track EQ', async ({ page }) => {
		test.setTimeout(60_000);
		const scenario = convolutionReverbCases.find(({ label }) => label === 'mono clip with flat track EQ');
		const { project, source, pcm, expected, end } = convolutionReverbProject(scenario);
		const archive = await tracktionAudioFixtureArchive(project, [{ source, pcm }], 'Room Reverb clip');
		const errors = collectClientErrors(page);
		await disableNativeSavePicker(page);
		await installTracktionListeningCapture(page, [0, 1]);
		await observeTracktionRenders(page);
		const editor = await bootEditor(page, '/en/', { showProjectBin: false });
		await editor.locator('[data-aup4-input]').setInputFiles(archive);
		await expect(editor).toHaveAttribute('data-project-id', project.id, { timeout: 20_000 });
		await waitForProjectActivation(editor);
		await editor.getByRole('button', { name: 'Play', exact: true }).click();
		const frames = 1_024;
		await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0), { timeout: 20_000 })
			.toBeGreaterThanOrEqual(frames * 2);
		const live = await page.evaluate(samples => globalThis.__tracktionListening.streams[0].slice(0, samples), frames * 2);
		for (const [channel, plane] of expected.entries()) {
			expect(maxSampleError(live.filter((_, index) => index % 2 === channel), plane)).toBeLessThan(2e-6);
		}
		const stop = editor.getByRole('button', { name: 'Stop', exact: true });
		if (await stop.isEnabled()) await stop.click();
		const dialog = await openExportDialog(page, editor);
		await dialog.getByRole('checkbox', { name: /^Include effect tails/u }).setChecked(true);
		await chooseDropdown(page, dialog.locator('[data-export-field="bitDepth"]'), '32-bit Float');
		await dialog.getByRole('button', { name: 'Export', exact: true }).click();
		const link = dialog.locator('[data-export-download]');
		await expect(link).toBeVisible({ timeout: 20_000 });
		const { channels } = readWavePcm(await readDownloadBytes(page, link));
		expect(channels).toHaveLength(2);
		for (const [channel, plane] of channels.entries()) {
			expect(plane).toHaveLength(end);
			expect(maxSampleError(plane, expected[channel])).toBeLessThan(2e-6);
		}
		expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end }]);
		expect(errors).toEqual([]);
	});

	test('adds convolution Reverb and updates its mix during playback', async ({ page }) => {
		test.setTimeout(60_000);
		await installTracktionListeningCapture(page);
		const errors = collectClientErrors(page);
		const editor = await bootEditor(page, '/en/', { showProjectBin: false });
		await importFiles(editor, [createWavFixture({ name: 'Reverb programme.wav', frequency: 440, duration: 12, channelCount: 1 })]);
		const panel = await openEffectsForTrack(editor, 1);
		await addRackEffect(page, panel, 'track', 'Reverb');
		const dialog = page.getByRole('dialog', { name: 'Reverb', exact: true });
		const control = (name) => dialog.locator(`[data-effect-param="${name}"]`);
		for (const name of ['mix', 'decay', 'preDelay']) await expect(control(name).locator('input').first()).toBeEnabled();
		await editor.getByRole('button', { name: 'Play', exact: true }).press('Enter');
		const capture = () => page.evaluate(() => {
			const { rackEdits, streams } = globalThis.__tracktionListening;
			const recent = streams[0]?.slice(-2_048) ?? [];
			return { peak: Math.max(0, ...recent.map(Math.abs)),
				mixes: rackEdits.filter(edit => edit.effectType === 'reverb').map(edit => edit.settings.mix), streamCount: streams.length };
		});
		await expect.poll(async () => (await capture()).peak).toBeGreaterThan(.25);
		await commitInput(control('mix').getByRole('spinbutton'), '1');
		await expect.poll(capture).toMatchObject({ mixes: [1], streamCount: 1 });
		await expect.poll(async () => (await capture()).peak).toBeCloseTo(.052, 2);
		await editor.getByRole('button', { name: 'Stop', exact: true }).press('Enter');
		expect(errors).toEqual([]);
	});
});

function parameter(dialog, label) {
	const escaped = label.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
	return dialog.getByRole('group', { name: new RegExp(`^${escaped}(?: \\(.*\\))?$`, 'u') });
}

async function openReverb(page, panel) {
	await panel.locator('[data-effect-rack]').getByRole('group', { name: EFFECT_NAME, exact: true })
		.getByRole('button', { name: 'Select effect', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: EFFECT_NAME, exact: true });
	await expect(dialog).toBeVisible();
	return dialog;
}

test.describe('Audacity Reverb realtime rack', () => {
	registerAudioEditorHooks();
	test.use({ viewport: { width: 1600, height: 1000 } });

	test('adds Reverb through the existing rack menu, persists its controls, and renders wet audio', async ({ page }) => {
		test.setTimeout(90_000);
		await disableNativeSavePicker(page);
		const errors = collectClientErrors(page);
		let editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [longTone]);
		let panel = await openEffectsForTrack(editor, 1);
		await addRackEffect(page, panel, 'track', EFFECT_NAME);
		let dialog = page.getByRole('dialog', { name: EFFECT_NAME, exact: true });
		for (const label of CONTROL_LABELS) {
			await expect(parameter(dialog, label).getByRole('spinbutton')).toBeVisible();
			await expect(parameter(dialog, label).getByRole('spinbutton')).toBeEnabled();
		}
		const preset = dialog.getByRole('button', { name: /^Preset(?::|$)/u });
		await preset.click();
		await page.getByRole('option', { name: 'Cathedral', exact: true }).click();
		await expect(preset).toContainText('Cathedral');
		await expect(parameter(dialog, 'Room size').getByRole('spinbutton')).toHaveValue('90');
		await expect(parameter(dialog, 'Tone high').getByRole('spinbutton')).toHaveValue('0');
		await commitInput(parameter(dialog, 'Room size').getByRole('spinbutton'), '80');
		await expect(preset).toContainText('*');
		await dialog.getByRole('checkbox', { name: 'Wet only', exact: true }).check();
		await expect(dialog.getByRole('checkbox', { name: 'Wet only', exact: true })).toBeChecked();
		await closeDialog(dialog);
		await closeEffectsPanel(panel);
		await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved', { timeout: 10_000 });
		await page.reload();
		editor = await waitForEditor(page);
		await waitForProjectActivation(editor);
		panel = await openEffectsForTrack(editor, 1);
		dialog = await openReverb(page, panel);
		await expect(parameter(dialog, 'Room size').getByRole('spinbutton')).toHaveValue('80');
		await expect(dialog.getByRole('checkbox', { name: 'Wet only', exact: true })).toBeChecked();
		await closeDialog(dialog);
		await closeEffectsPanel(panel);
		await editor.getByRole('button', { name: 'Play', exact: true }).click();
		const pause = editor.getByRole('button', { name: 'Pause', exact: true });
		await expect(pause).toBeVisible();
		await pause.click();
		const exportDialog = await openExportDialog(page, editor);
		await chooseDropdown(page, exportDialog.locator('[data-export-field="format"]'), 'WAV');
		await exportDialog.getByRole('button', { name: 'Export', exact: true }).click();
		const link = exportDialog.locator('[data-export-download]');
		await expect(link).toBeVisible({ timeout: 20_000 });
		const downloadPromise = page.waitForEvent('download');
		await link.click();
		const bytes = await downloadBytes(await downloadPromise);
		// Wet-only mutes the dry branch, so nonzero samples exercise the processor.
		expect(wavPeak(bytes)).toBeGreaterThan(0.0001);
		expect(errors).toEqual([]);
	});

	test.describe('Tracktion playback output', () => {
		test.use({ bypassCSP: true, browserCoverage: false });

		test('plays a wet-only Reverb clip and exports its complete Tracktion tail', async ({ page }) => {
			test.setTimeout(60_000);
			const { project, source, pcm, expected, end } = audacityReverbTailProject();
			const archive = await tracktionAudioFixtureArchive(project, [{ source, pcm }], 'Wet-only Reverb clip');
			const errors = collectClientErrors(page);
			await disableNativeSavePicker(page);
			await installTracktionListeningCapture(page);
			await observeTracktionRenders(page);
			const editor = await bootEditor(page, '/en/', { showProjectBin: false });
			await editor.locator('[data-aup4-input]').setInputFiles(archive);
			await expect(editor).toHaveAttribute('data-project-id', project.id, { timeout: 20_000 });
			await waitForProjectActivation(editor);
			const firstWet = expected[0].findIndex(sample => Math.abs(sample) > .004);
			expect(firstWet).toBeGreaterThan(931);
			await editor.getByRole('button', { name: 'Play', exact: true }).click();
			await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0), { timeout: 20_000 })
				.toBeGreaterThan(firstWet + 128);
			const live = await page.evaluate(frames => globalThis.__tracktionListening.streams[0].slice(0, frames), firstWet + 128);
			expect(maxSampleError(live, expected[0])).toBeLessThan(2e-6);
			await editor.getByRole('button', { name: 'Stop', exact: true }).click();
			const exported = await exportSamples(page, editor, { includeTail: true });
			expect(exported).toHaveLength(end);
			expect(maxSampleError(exported, expected[0])).toBeLessThan(2e-6);
			expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end }]);
			expect(errors).toEqual([]);
		});
	});

	test('imports native realtime Reverb as editable, exports its native settings, and reopens without missing effects', async ({ page }) => {
		test.setTimeout(90_000);
		await disableNativeSavePicker(page);
		const errors = collectClientErrors(page);
		const editor = await bootEditor(page, '/embed/en/');
		await openAup4(page, editor, await nativeReverbProject(), 'native-reverb.aup4');
		const panel = await openEffectsForTrack(editor, 0);
		await expect(panel.getByRole('group', { name: /^Missing:/u })).toHaveCount(0);
		let dialog = await openReverb(page, panel);
		for (const [index, label] of CONTROL_LABELS.entries()) {
			await expect(parameter(dialog, label).getByRole('spinbutton')).toHaveValue(NATIVE_PARAMETERS[index][1]);
		}
		await expect(dialog.getByRole('checkbox', { name: 'Wet only', exact: true })).toBeChecked();
		await commitInput(parameter(dialog, 'Room size').getByRole('spinbutton'), '80');
		await dialog.getByRole('checkbox', { name: 'Wet only', exact: true }).uncheck();
		await closeDialog(dialog);
		await closeEffectsPanel(panel);
		const downloadPromise = page.waitForEvent('download');
		await chooseNestedCommandAction(page, editor, 'File', ['Export other', 'Export AUP4']);
		const download = await downloadPromise;
		const bytes = await downloadBytes(download);
		const exported = await nativeReverbParameters(bytes);
		expect(exported).toEqual(new Map(NATIVE_PARAMETERS.map(([name, value]) => [
			name, name === 'RoomSize' ? '80' : name === 'WetOnly' ? '0' : value,
		])));
		await openAup4(page, editor, bytes, download.suggestedFilename());
		const reopenedPanel = await openEffectsForTrack(editor, 0);
		await expect(reopenedPanel.getByRole('group', { name: /^Missing:/u })).toHaveCount(0);
		dialog = await openReverb(page, reopenedPanel);
		await expect(parameter(dialog, 'Room size').getByRole('spinbutton')).toHaveValue('80');
		await expect(dialog.getByRole('checkbox', { name: 'Wet only', exact: true })).not.toBeChecked();
		await closeDialog(dialog);
		await closeEffectsPanel(reopenedPanel);
		expect(errors).toEqual([]);
	});
});

function maxSampleError(actual, expected) {
	let maximum = 0;
	for (const [frame, sample] of actual.entries()) maximum = Math.max(maximum, Math.abs(sample - expected[frame]));
	return maximum;
}

async function openAup4(page, editor, bytes, name) {
	const chooser = page.waitForEvent('filechooser');
	await chooseFileAction(page, editor, 'Open');
	await (await chooser).setFiles({
		name, mimeType: 'application/x-audacity-project', buffer: Buffer.from(bytes),
	});
	await expect(editor.locator('[data-status]')).toContainText('Audacity project opened', { timeout: 30_000 });
	await expect(editor.getByRole('region', { name: 'AUP4 Compatibility Report', exact: true })).toContainText('0 missing');
}

async function nativeReverbProject() {
	const SQL = await initSqlJs();
	const database = new SQL.Database(aup4NativeRichFixture());
	try {
		const document = readAup4Document(database);
		const root = decodeAudacityBinaryXml(document.dictionary, document.document).root;
		const track = audacityXmlChildren(root, 'wavetrack')[0];
		const rack = audacityXmlChildren(track, 'effects')[0];
		rack.content.push({ kind: 'node', node: createAudacityXmlNode('effect', [
			{ kind: 'attribute', name: 'active', type: 'bool', value: true },
			{ kind: 'attribute', name: 'id', type: 'string', value: NATIVE_ID },
		], [{ kind: 'node', node: createAudacityXmlNode('parameters', [], NATIVE_PARAMETERS.map(([name, value]) => ({
			kind: 'node', node: createAudacityXmlNode('parameter', [
				{ kind: 'attribute', name: 'name', type: 'string', value: name },
				{ kind: 'attribute', name: 'value', type: 'string', value },
			]),
		}))) }]) });
		writeAup4Document(database, encodeAudacityBinaryXml(root), { autosave: false, now: 0 });
		return Buffer.from(database.export());
	} finally {
		database.close();
	}
}

async function nativeReverbParameters(bytes) {
	const SQL = await initSqlJs();
	const database = new SQL.Database(bytes);
	try {
		const document = readAup4Document(database);
		const root = decodeAudacityBinaryXml(document.dictionary, document.document).root;
		const track = audacityXmlChildren(root, 'wavetrack')[0];
		const rack = audacityXmlChildren(track, 'effects')[0];
		const effect = audacityXmlChildren(rack, 'effect').find(node => audacityXmlAttribute(node, 'id', '') === NATIVE_ID);
		expect(effect).toBeDefined();
		const parameters = audacityXmlChildren(effect, 'parameters')[0];
		return new Map(audacityXmlChildren(parameters, 'parameter').map(node => [
			audacityXmlAttribute(node, 'name', ''), audacityXmlAttribute(node, 'value', ''),
		]));
	} finally {
		database.close();
	}
}

function wavPeak(bytes) {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let offset = 12;
	while (offset + 8 <= bytes.byteLength) {
		const id = new TextDecoder('ascii').decode(bytes.subarray(offset, offset + 4));
		const size = view.getUint32(offset + 4, true);
		if (id === 'data') {
			let maximum = 0;
			for (let sample = offset + 8; sample + 2 < offset + 8 + size; sample += 3) {
				let value = bytes[sample] | (bytes[sample + 1] << 8) | (bytes[sample + 2] << 16);
				if (value & 0x800000) value |= 0xff000000;
				maximum = Math.max(maximum, Math.abs(value / 0x800000));
			}
			return maximum;
		}
		offset += 8 + size + (size & 1);
	}
	return 0;
}

/* SPDX-License-Identifier: AGPL-3.0-only */
import { expect, test, createWavFixture } from './audio-editor-test-fixtures.js';
import { bootEditor, importFiles, openNestedCommandMenu, chooseNestedCommandAction, trackNameText,
	waitForProjectActivation } from './audio-editor-test-helpers.js';
import { installDesktopSpeedWarmupManifest } from './helpers/desktop-speed-warmup-fixture.js';
import { installDesktopProjectLibrary } from './helpers/soundscaper-desktop-project-library-host.js';
import { tracktionSavedPluginProject } from '../../native/soundscaper-tracktion/tests/saved_effect_fixture.ts';
import { applySoundscaperProjectCommand } from '../../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperScapeNativeRuntime } from '../../src/soundscaper/editor-scape-native.ts';

test('Effect > JUCE selects Chorus and saves Tracktion parameters for the specific rack instance', async ({ page }) => {
	await page.addInitScript(installDesktopProjectLibrary, { nativePluginStates: true });
	await page.addInitScript(installTracktionEffectHost);
	await installDesktopSpeedWarmupManifest(page);
	const editor = await bootEditor(page, '/embed/en/');
	await importFiles(editor, [createWavFixture({ name: 'chorus-source.wav', duration: 1, channelCount: 2 })]);
	const menu = await openNestedCommandMenu(page, editor, 'Effect', ['JUCE']);
	await expect(menu.getByRole('menuitem')).toHaveCount(18);
	for (const label of ['Gain', 'Convolution Reverb', 'Reverb', 'Chorus', 'Phaser', 'Compressor', 'Noise Gate',
		'Limiter', 'Ladder Filter', 'Delay', 'Waveshaper', 'Panner', 'Bias', 'IIR Filter', 'FIR Filter',
		'State Variable Filter', 'First Order Filter', 'Linkwitz-Riley Filter']) {
		await expect(menu.getByRole('menuitem', { name: label, exact: true })).toBeEnabled();
	}
	const gain = menu.getByRole('menuitem', { name: 'Gain', exact: true });
	await gain.focus();
	await expect(page.getByRole('tooltip')).toHaveText('Adjust the signal level with a constant amplification.');
	await gain.press('ArrowDown');
	const convolution = menu.getByRole('menuitem', { name: 'Convolution Reverb', exact: true });
	await expect(convolution).toBeFocused();
	await expect(page.getByRole('tooltip')).toHaveCount(0);
	await page.clock.install();
	await convolution.hover();
	await page.clock.runFor(500);
	await expect(page.getByRole('tooltip')).toHaveCount(0);
	await expect(convolution).not.toHaveAttribute('title');
	await menu.getByRole('menuitem', { name: 'Chorus', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'Plugin Manager', exact: true });
	const installed = dialog.getByRole('combobox', { name: 'Installed native plug-ins' });
	await expect(installed.locator('option:checked')).toHaveText('JUCE Chorus · Test host · CLAP');
	await dialog.getByRole('button', { name: 'Add effect', exact: true }).click();
	await expect(dialog.getByRole('slider')).toHaveCount(6);
	const parameter = dialog.getByRole('slider').first();
	await expect(parameter).toHaveValue('0.5');
	await parameter.press('End');
	await expect(parameter).toHaveValue('1');
	await dialog.getByRole('button', { name: 'Apply effect', exact: true }).click();
	await expect(parameter).toBeHidden();
	await dialog.getByRole('button', { name: 'Plug-in parameters', exact: true }).click();
	await expect(parameter).toHaveValue('1');
	const openVendor = dialog.getByRole('button', { name: 'Open vendor interface' });
	const closeVendor = dialog.getByRole('button', { name: 'Close vendor interface' });
	await openVendor.click();
	await expect(closeVendor).toBeVisible();
	await expect(dialog.getByRole('button', { name: 'Add effect', exact: true })).toBeDisabled();
	await dialog.getByRole('button', { name: 'Discard', exact: true }).click();
	await dialog.getByRole('button', { name: 'Plug-in parameters', exact: true }).click();
	await expect(parameter).toHaveValue('1');
	await openVendor.click();
	await closeVendor.click();
	await dialog.getByRole('button', { name: 'Plug-in parameters', exact: true }).click();
	await expect(parameter).toHaveValue('0.75');
	await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
	await expect(dialog).toBeHidden();
	await chooseNestedCommandAction(page, editor, 'Effect', ['JUCE', 'Chorus']);
	await expect(installed.locator('option:checked')).toHaveText('JUCE Chorus · Test host · CLAP');
	await dialog.getByRole('button', { name: 'Add effect', exact: true }).click();
	await expect(parameter).toHaveValue('0.5');
	await expect(dialog.getByRole('combobox', { name: 'Audio Plugins', exact: true }).locator('option')).toHaveCount(3);
});

test('Plugin Manager keeps a native clip effect separate from its track rack', async ({ page }) => {
	await page.addInitScript(installDesktopProjectLibrary, { nativePluginStates: true });
	await page.addInitScript(installTracktionEffectHost);
	await installDesktopSpeedWarmupManifest(page);
	const editor = await bootEditor(page, '/embed/en/');
	await importFiles(editor, [createWavFixture({ name: 'clip-source.wav', duration: 1, channelCount: 2 })]);
	await editor.locator('[data-clip-id] .clip-header').click();
	await chooseNestedCommandAction(page, editor, 'Effect', ['JUCE', 'Chorus']);
	const dialog = page.getByRole('dialog', { name: 'Plugin Manager', exact: true });
	const target = dialog.getByRole('combobox', { name: 'Effect target' });
	const rack = dialog.getByRole('combobox', { name: 'Audio Plugins', exact: true });
	await expect(target).toHaveValue('track');
	await expect(target.getByRole('option', { name: /^Clip ·/u })).toContainText('clip-source');
	await target.selectOption('clip');
	await dialog.getByRole('button', { name: 'Add effect', exact: true }).click();
	await expect(rack.locator('option:checked')).toHaveText('1. JUCE Chorus');
	await dialog.getByRole('slider').first().press('End');
	await dialog.getByRole('button', { name: 'Apply effect', exact: true }).click();
	await target.selectOption('track');
	await expect(rack).toBeHidden();
	await target.selectOption('clip');
	await rack.selectOption({ label: '1. JUCE Chorus' });
	await dialog.getByRole('button', { name: 'Plug-in parameters', exact: true }).click();
	await expect(dialog.getByRole('slider').first()).toHaveValue('1');
});

test('an installed clip plug-in can be recalled from a playlist after opening its Scape file', async ({ page }) => {
	const identity = { format: 'clap', stablePluginId: 'org.soundscaper.juce.chorus', binarySha256: 'c'.repeat(64) };
	const { project, store } = await tracktionSavedPluginProject({ identity, bytes: new Uint8Array(6).fill(75) });
	let archive;
	try {
		const without = applySoundscaperProjectCommand(project, { type: 'effect/remove', scope: 'track', trackId: 'track', effectId: 'gain' });
		const wet = applySoundscaperProjectCommand(without, { type: 'native-plugin/bind', operation: 'author', trackId: 'track', clipId: 'clip',
			effect: project.tracks.find(({ type }) => type === 'audio').effects[0], state: project.nativePluginStates[0] });
		const empty = applySoundscaperProjectCommand(wet, { type: 'track/playlist-create', trackId: 'track', id: 'empty', name: 'Empty',
			originalId: 'wet', originalName: 'Treatment', mode: 'empty' });
		const { blob } = await createSoundscaperScapeNativeRuntime().exportScapeProject(empty, store);
		archive = { name: 'Playlist archive.sscape', mimeType: 'application/zip', buffer: Buffer.from(await blob.arrayBuffer()) };
	} finally { await store.close(); }
	await page.addInitScript(installDesktopProjectLibrary, { nativePluginStates: true });
	await page.addInitScript(installTracktionEffectHost);
	await installDesktopSpeedWarmupManifest(page);
	const editor = await bootEditor(page, '/embed/en/');
	await editor.locator('[data-aup4-input]').setInputFiles(archive);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	await expect(page.getByRole('dialog', { name: 'Project features unavailable' })).toHaveCount(0);
	expect(await page.evaluate(() => globalThis.__tracktionAvailabilityRequests)).toContainEqual({
		format: identity.format, stableId: identity.stablePluginId, sha256: identity.binarySha256,
	});
	await trackNameText(editor).click();
	await chooseNestedCommandAction(page, editor, 'Tracks', ['Track playlists']);
	const playlists = page.getByRole('dialog', { name: 'Track playlists', exact: true });
	await playlists.getByRole('listbox', { name: 'Playlists', exact: true }).selectOption({ label: 'Treatment' });
	await playlists.getByRole('button', { name: 'Activate playlist' }).click();
	await playlists.getByRole('button', { name: 'Close', exact: true }).filter({ hasText: 'Close' }).click();
	await editor.locator('[data-clip-id="clip"] .clip-header').click();
	await chooseNestedCommandAction(page, editor, 'Effect', ['JUCE', 'Chorus']);
	const dialog = page.getByRole('dialog', { name: 'Plugin Manager', exact: true });
	await dialog.getByRole('combobox', { name: 'Effect target' }).selectOption('clip');
	await dialog.getByRole('combobox', { name: 'Audio Plugins', exact: true }).selectOption({ label: '1. JUCE Chorus' });
	await dialog.getByRole('button', { name: 'Plug-in parameters', exact: true }).click();
	await expect(dialog.getByRole('slider').first()).toHaveValue('0.75');
});

function installTracktionEffectHost() {
	globalThis.soundscaperDesktop = { v1: {} };
	const identity = { format: 'clap', stableId: 'org.soundscaper.juce.chorus', sha256: 'c'.repeat(64) };
	const installationId = 'i' + 'c'.repeat(15);
	const catalog = [
		{ id: 'i' + 'b'.repeat(15), name: 'JUCE Gain', vendor: 'Test host', format: 'clap', stableId: 'org.soundscaper.juce.gain', allowed: true },
		{ id: installationId, name: 'JUCE Chorus', vendor: 'Test host', format: 'clap', stableId: identity.stableId, allowed: true },
	];
	let vendorState = null;
	globalThis.__tracktionAvailabilityRequests = [];
	globalThis.soundscaperTracktion = {
		checkSavedPlaybackEffects: async (effects) => {
			globalThis.__tracktionAvailabilityRequests.push(...effects);
			return effects.map(effect => effect.format === identity.format && effect.stableId === identity.stableId && effect.sha256 === identity.sha256);
		},
		effectAuthoring: {
			catalog: async () => catalog,
			scan: async () => catalog,
			initialize: async ({ installationId: selected }) => {
				if (selected !== installationId) throw new Error('Expected Chorus');
				return { identity, bytes: new Uint8Array(6).fill(50), latencyFrames: 0 };
			},
			parameters: async ({ bytes }) => Array.from(bytes, (value, index) => ({
				index, value: value / 100, id: `parameter-${index}`, name: `Parameter ${index + 1}`,
				label: '', defaultValue: 0.5, minimumValue: 0, maximumValue: 1, flags: 0,
			})),
			updateParameters: async ({ bytes, changes }) => {
				const updated = Uint8Array.from(bytes);
				for (const { index, value } of changes) updated[index] = Math.round(value * 100);
				return { bytes: updated, latencyFrames: 32 };
			},
			vendor: {
				open: async ({ bytes }) => {
					if (vendorState) throw new Error('A vendor window is already open.');
					vendorState = Uint8Array.from(bytes);
					vendorState[0] = 75;
					return 'fixture-window';
				},
				close: async (id, save) => {
					if (id !== 'fixture-window' || !vendorState) throw new Error('Invalid vendor window.');
					const updated = vendorState;
					vendorState = null;
					return save ? { bytes: updated, latencyFrames: 32 } : null;
				},
			},
		},
	};
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import { installDesktopSpeedWarmupManifest } from './helpers/desktop-speed-warmup-fixture.js';
import { expect, test } from './audio-editor-test-fixtures.js';
import {
	bootEditor,
	chooseCommandAction,
	chooseNestedCommandAction,
	getMenuItem,
	openNestedCommandMenu,
	waitForEditor,
} from './audio-editor-test-helpers.js';

test('Audio settings and Audio setup share host selection without native-helper dialogs', async ({ page }) => {
	await installNativeServicesFixture(page, false, true);
	const editor = await bootEditor(page, '/embed/en/');
	await chooseCommandAction(page, editor, 'Edit', 'Preferences');
	const preferences = page.getByRole('dialog', { name: 'Editor preferences', exact: true });
	await preferences.getByRole('tab', { name: /Audio settings$/u }).click();
	const host = preferences.getByRole('combobox', { name: 'Host', exact: true });
	await expect(host).toHaveValue('electron');
	await expect(host).toContainText('Electron');
	await expect(host).toContainText('ALSA');
	await expect(host).toContainText('PipeWire');
	await expect(preferences.getByRole('button', { name: 'Enable microphones', exact: true })).toBeVisible();
	await expect(preferences.getByRole('button', { name: 'Native audio device', exact: true })).toHaveCount(0);
	await expect(preferences.getByRole('button', { name: 'Native audio and latency', exact: true })).toHaveCount(0);
	await expect(preferences.getByRole('checkbox', { name: 'Use Native Audio Helper', exact: true })).toHaveCount(0);
	await host.selectOption('alsa');
	await expect(preferences.getByRole('button', { name: 'Enable microphones', exact: true })).toHaveCount(0);
	await expect(preferences.getByRole('combobox', { name: 'Microphone', exact: true })).toContainText('Studio interface');
	await expect(preferences.getByRole('combobox', { name: 'Speakers', exact: true })).toContainText('Studio interface');
	const sampleRate = preferences.getByRole('combobox', { name: 'Recording sample rate', exact: true });
	await sampleRate.selectOption('96000');
	await expect(sampleRate).toHaveValue('96000');
	await expect.poll(() => page.evaluate(() => globalThis.__nativeHostOpenRequests.some((request) => request.sampleRate === 96000))).toBe(true);
	await preferences.getByRole('button', { name: 'Close', exact: true }).filter({ hasText: /^Close$/u }).click();
	await editor.locator('[data-action-bar]').getByRole('button', { name: 'Audio setup', exact: true }).click();
	const setup = editor.getByRole('dialog', { name: 'Audio setup', exact: true });
	await expect(setup.getByRole('combobox', { name: 'Host', exact: true })).toHaveValue('alsa');
	await expect(setup.getByRole('combobox', { name: 'Recording sample rate', exact: true })).toHaveValue('96000');
	await expect(setup.getByRole('radiogroup', { name: 'Recording channels', exact: true })).toBeVisible();
	await expect(setup).toContainText('Choose the number of channels for your next recording.');
	await page.reload();
	const reloaded = await waitForEditor(page);
	await reloaded.locator('[data-action-bar]').getByRole('button', { name: 'Audio setup', exact: true }).click();
	const restored = reloaded.getByRole('dialog', { name: 'Audio setup', exact: true });
	await expect(restored.getByRole('combobox', { name: 'Host', exact: true })).toHaveValue('alsa');
	await expect(restored.getByRole('combobox', { name: 'Recording sample rate', exact: true })).toHaveValue('96000');
	await expect(restored.getByRole('combobox', { name: 'Microphone', exact: true })).toContainText('Studio interface');
});

test('switching audio hosts replaces devices and refresh preserves the chosen inventory', async ({ page }) => {
	await installNativeServicesFixture(page, false, true);
	const editor = await bootEditor(page, '/embed/en/');
	await editor.locator('[data-action-bar]').getByRole('button', { name: 'Audio setup', exact: true }).click();
	const setup = editor.getByRole('dialog', { name: 'Audio setup', exact: true });
	const host = setup.getByRole('combobox', { name: 'Host', exact: true });
	const microphone = setup.getByRole('combobox', { name: 'Microphone', exact: true });
	const speakers = setup.getByRole('combobox', { name: 'Speakers', exact: true });
	await host.selectOption('alsa');
	await expect(microphone).toContainText('Studio interface');
	await host.selectOption('pipewire');
	await expect(microphone).toContainText('PipeWire interface');
	await expect(microphone).not.toContainText('Studio interface');
	await expect(speakers).toContainText('PipeWire interface');
	await setup.getByRole('button', { name: 'Refresh devices', exact: true }).click();
	await expect(microphone).toContainText('PipeWire interface');
	await expect(setup.getByRole('alert')).toContainText('The selected audio device could not be opened. Refresh audio devices or choose another device.');
	await host.selectOption('electron');
	await expect(microphone).not.toContainText('PipeWire interface');
	await expect(speakers).not.toContainText('PipeWire interface');
	await expect(setup.getByRole('button', { name: 'Enable microphones', exact: true })).toBeVisible();
	await expect(setup.getByRole('combobox', { name: 'Recording sample rate', exact: true })).toHaveCount(0);
	await expect(page.locator('[data-soundscaper-native-services-dialog="true"]')).toHaveCount(0);
});

test('Plugin Manager stays available with processing off and supports keyboard and narrow themes', async ({ page }) => {
	await installNativeServicesFixture(page);
	const editor = await bootEditor(page, '/embed/en/');
	await chooseCommandAction(page, editor, 'Effect', 'Plugin Manager');
	const dialog = page.getByRole('dialog', { name: 'Plugin Manager', exact: true });
	await expect(dialog.getByRole('tab', { name: 'Devices', exact: true })).toHaveCount(0);
	const refreshBox = await dialog.getByRole('button', { name: 'Refresh', exact: true }).boundingBox();
	const closeBox = await dialog.getByRole('button', { name: 'Close', exact: true }).filter({ hasText: /^Close$/u }).boundingBox();
	expect(refreshBox.y).toBe(closeBox.y);
	await dialog.getByRole('textbox', { name: 'Search plugins' }).fill('no plugin');
	await expect(dialog.getByRole('table')).toBeVisible();
	const installed = dialog.getByRole('tab', { name: 'Installed', exact: true });
	await installed.focus();
	await installed.press('ArrowRight');
	await expect(installed).toBeFocused();
	await expect(dialog.getByRole('tab', { name: 'Scanning & Settings' })).toHaveCount(0);
	await page.setViewportSize({ width: 390, height: 844 });
	for (const theme of ['dark', 'light']) {
		await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
		await expect(dialog.locator('.button').first()).toHaveCSS('--button-bg-idle', theme === 'dark' ? '#515A63' : '#D3D4DC');
		const box = await dialog.boundingBox();
		expect(box.x).toBeGreaterThanOrEqual(0);
		expect(box.x + box.width).toBeLessThanOrEqual(390);
	}
	await page.emulateMedia({ forcedColors: 'active' });
	await expect(installed).toBeFocused();
	await page.setViewportSize({ width: 1280, height: 720 });
	await page.keyboard.press('Escape');
	await expect(dialog).toHaveCount(0);
	await expect(editor.getByRole('menuitem', { name: 'Effect', exact: true })).toBeFocused();
	await expect.poll(() => page.evaluate(() => globalThis.__soundscaperNativeRuntimeCalls)).toEqual([]);
});

test('Plugin Manager filters installed rows and allows only the selected installation', async ({ page }) => {
	await installNativeServicesFixture(page, true);
	const editor = await bootEditor(page, '/embed/en/');
	await chooseCommandAction(page, editor, 'Effect', 'Plugin Manager');
	const dialog = page.getByRole('dialog', { name: 'Plugin Manager', exact: true });
	const search = dialog.getByRole('textbox', { name: 'Search plugins' });
	await expect(dialog.locator('[data-native-plugin-entry]')).toHaveCount(3);
	await dialog.getByRole('button', { name: /^Status(?::|$)/u }).click();
	await page.getByRole('option', { name: 'Incompatible', exact: true }).click();
	await expect(dialog.locator('[data-native-plugin-entry]')).toHaveCount(1);
	await expect(dialog.getByRole('row', { name: 'Broken Fixture VST2 Incompatible', exact: true })).toBeVisible();
	await dialog.getByRole('button', { name: /^Status(?::|$)/u }).click();
	await page.getByRole('option', { name: 'Disabled', exact: true }).click();
	await expect(dialog.locator('[data-native-plugin-entry]')).toHaveCount(1);
	await dialog.getByRole('button', { name: 'Echo', exact: true }).click();
	await expect(dialog.getByRole('region', { name: 'Plugin details' })).toContainText('Allow this version');
	await search.fill('absent');
	await expect(dialog.getByRole('region', { name: 'Plugin details' })).toHaveCount(0);
	await expect(dialog.getByText('No plugins match these filters.', { exact: true })).toBeVisible();
	await search.fill('Echo');
	await expect.poll(() => page.evaluate(() => globalThis.__soundscaperNativeRuntimeCalls)).toEqual([]);
	await dialog.locator('[data-native-plugin-allowance="allow"]').click();
	await expect.poll(() => page.evaluate(() => globalThis.__soundscaperNativeRuntimeCalls)).toEqual(['allowance:echo-install:true']);
	await expect(dialog.locator('[data-native-plugin-allowance="revoke"]')).toBeVisible();
	await expect(dialog.locator('[data-native-plugin-instantiate]')).toBeDisabled();
});

test('Framescaper never exposes the Soundscaper native-services surface', async ({ page }) => {
	await installNativeServicesFixture(page);
	const framescaper = await bootEditor(page, '/framescaper/embed/en/');
	await expect(framescaper).toHaveAttribute('data-product', 'framescaper');
	const framescaperTools = await openNestedCommandMenu(page, framescaper, 'Tools', []);
	await expect(getMenuItem(framescaperTools, 'Audio setup')).toHaveCount(0);
	await page.keyboard.press('Escape');
	const framescaperEffects = await openNestedCommandMenu(page, framescaper, 'Effect', []);
	await expect(getMenuItem(framescaperEffects, 'Native effects')).toHaveCount(0);
	await page.keyboard.press('Escape');
	await expect(page.locator('[data-soundscaper-native-services-dialog="true"]')).toHaveCount(0);
	await expect.poll(() => page.evaluate(() => globalThis.__soundscaperNativeRuntimeCalls)).toEqual([]);
});

test('Effects preferences manages supported plugin folders without format switches', async ({ page }) => {
	await installNativeServicesFixture(page, false, false, true);
	const editor = await bootEditor(page, '/embed/en/');
	await chooseCommandAction(page, editor, 'Edit', 'Preferences');
	const preferences = page.getByRole('dialog', { name: 'Editor preferences', exact: true });
	await preferences.getByRole('tab', { name: /Effects$/u }).click();
	const organization = preferences.getByRole('group', { name: 'Effect menu organization', exact: true });
	const enableScanning = preferences.getByRole('checkbox', { name: 'Enable plugin scanning', exact: true });
	await expect(organization).toBeVisible();
	const organizationBox = await organization.boundingBox();
	const pluginsBox = await enableScanning.boundingBox();
	expect(pluginsBox.y - (organizationBox.y + organizationBox.height)).toBeGreaterThanOrEqual(18);
	const folders = preferences.getByRole('group', { name: 'VST3', exact: true });
	await expect(folders).toBeVisible();
	await expect(preferences.getByText('Not available on this system', { exact: true })).toHaveCount(0);
	await expect(preferences.getByRole('group', { name: 'Audio Units', exact: true })).toHaveCount(0);
	await expect(preferences.getByRole('button', { name: /Allow scanning|Stop scanning|Admit folder/u })).toHaveCount(0);
	const system = folders.getByRole('checkbox', { name: 'System VST3 folder', exact: true });
	await expect(system).not.toBeChecked();
	await system.click();
	await expect(system).toBeChecked();
	await expect.poll(() => page.evaluate(() => globalThis.__soundscaperNativeRuntimeCalls))
		.toEqual(['consent:vst3:grant:', 'consent:vst3:add-standard-root:system-vst3']);
	await folders.getByRole('button', { name: 'Add path: VST3', exact: true }).click();
	await expect(folders.getByText('/opt/vendor/plugins', { exact: true })).toBeVisible();
	await expect(folders.getByRole('checkbox')).toHaveCount(1);
	await folders.getByRole('button', { name: 'Remove path: /opt/vendor/plugins', exact: true }).click();
	await expect(folders.getByText('/opt/vendor/plugins', { exact: true })).toHaveCount(0);
	await system.click();
	await expect(system).not.toBeChecked();
	await expect(preferences.getByRole('button', { name: 'Scan for plugins', exact: true })).toBeDisabled();
	await system.click();
	await expect(system).toBeChecked();
	await preferences.getByRole('checkbox', { name: 'Enable plugin scanning', exact: true }).click();
	await expect(preferences.getByRole('button', { name: 'Scan for plugins', exact: true })).toBeEnabled();
	await preferences.getByRole('button', { name: 'Scan for plugins', exact: true }).click();
	await expect.poll(() => page.evaluate(() => globalThis.__soundscaperNativeRuntimeCalls))
		.toContain('scan:vst3:system-vst3');
	await preferences.getByRole('button', { name: 'Close', exact: true }).filter({ hasText: /^Close$/u }).click();
	await chooseCommandAction(page, editor, 'Edit', 'Preferences');
	await preferences.getByRole('tab', { name: /Effects$/u }).click();
	await expect(folders.getByRole('checkbox', { name: 'System VST3 folder', exact: true })).toBeChecked();
	await folders.getByRole('button', { name: 'Add path: VST3', exact: true }).click();
	await page.setViewportSize({ width: 390, height: 844 });
	await expect(folders.getByText('/opt/vendor/plugins', { exact: true })).toBeVisible();
	await expect(folders.getByRole('button', { name: 'Add path: VST3', exact: true })).toBeVisible();
	const box = await folders.boundingBox();
	expect(box.x).toBeGreaterThanOrEqual(0);
	expect(box.x + box.width).toBeLessThanOrEqual(390);
});


test('Windows x64 bridge defaults on, can be disabled, and is restored by factory reset', async ({ page }) => {
	await installNativeServicesFixture(page, false, false, true, { bridge: true });
	const editor = await bootEditor(page, '/embed/en/');
	await chooseCommandAction(page, editor, 'Edit', 'Preferences');
	const preferences = page.getByRole('dialog', { name: 'Editor preferences', exact: true });
	await preferences.getByRole('tab', { name: /Effects$/u }).click();
	const bridge = preferences.getByRole('checkbox', { name: 'Enable 32-bit VST2 plugins', exact: true });
	await expect(bridge).toBeChecked();
	await bridge.click(); await expect(bridge).not.toBeChecked();
	await preferences.getByRole('button', { name: 'Close', exact: true }).filter({ hasText: /^Close$/u }).click();
	await chooseCommandAction(page, editor, 'Edit', 'Preferences');
	await preferences.getByRole('tab', { name: /Effects$/u }).click();
	await expect(bridge).not.toBeChecked();
	await bridge.click(); await expect(bridge).toBeChecked();
	await bridge.click(); await expect(bridge).not.toBeChecked();
	await expect.poll(() => page.evaluate(() => globalThis.__soundscaperNativeRuntimeCalls))
		.toEqual(['consent:vst2:disable-x86-vst2:', 'consent:vst2:enable-x86-vst2:', 'consent:vst2:disable-x86-vst2:']);
	await preferences.getByRole('button', { name: 'Close', exact: true }).filter({ hasText: /^Close$/u }).click();
	await chooseCommandAction(page, editor, 'Help', 'Revert to factory settings');
	const confirm = page.getByRole('dialog', { name: 'Revert to factory settings', exact: true });
	await confirm.getByRole('button', { name: 'Revert settings', exact: true }).click();
	await expect(confirm).toHaveCount(0);
	await chooseCommandAction(page, editor, 'Edit', 'Preferences');
	await preferences.getByRole('tab', { name: /Effects$/u }).click();
	await expect(bridge).toBeChecked();
});

test('Linux Windows VST3 hosting is opt-in and Wine can be rescanned or selected in Effects preferences', async ({ page }) => {
	await installNativeServicesFixture(page, false, false, true, { wine: true });
	const editor = await bootEditor(page, '/embed/en/');
	await expect(editor.getByRole('checkbox', { name: 'Enable Windows VST3 plugins with Wine', exact: true })).toHaveCount(0);
	await chooseCommandAction(page, editor, 'Edit', 'Preferences');
	const preferences = page.getByRole('dialog', { name: 'Editor preferences', exact: true });
	await preferences.getByRole('tab', { name: /Effects$/u }).click();
	const bridge = preferences.getByRole('checkbox', { name: 'Enable Windows VST3 plugins with Wine', exact: true });
	const wine = preferences.getByRole('status', { name: 'Wine installation', exact: true });
	await expect(bridge).not.toBeChecked();
	await expect(wine).toContainText('Wine was not found.');
	await preferences.getByRole('button', { name: 'Rescan Wine', exact: true }).click();
	await expect(wine).toContainText('/usr/bin/wine');
	await bridge.click(); await expect(bridge).toBeChecked();
	await preferences.getByRole('button', { name: 'Browse for Wine', exact: true }).click();
	await expect(wine).toContainText('/opt/custom/wine');
	await preferences.getByRole('button', { name: 'Use automatic Wine detection', exact: true }).click();
	await expect(wine).toContainText('/usr/bin/wine');
	await bridge.click(); await expect(bridge).not.toBeChecked();
	await expect.poll(() => page.evaluate(() => globalThis.__soundscaperNativeRuntimeCalls)).toEqual([
		'consent:vst3:rescan-wine:', 'consent:vst3:enable-wine-vst3:', 'consent:vst3:browse-wine:',
		'consent:vst3:clear-wine:', 'consent:vst3:disable-wine-vst3:',
	]);
});

test('desktop startup scans in the background with a progress toast and a preferences cancellation link', async ({ page }) => {
	await installNativeServicesFixture(page, false, false, true, { startup: true });
	const editor = await bootEditor(page, '/embed/en/');
	const toast = editor.getByRole('region', { name: 'Scanning for plugins', exact: true });
	await expect(toast).toBeVisible();
	const progressCopy = toast.getByText('0%', { exact: true });
	await expect(progressCopy).toBeVisible();
	for (const theme of ['dark', 'light']) {
		await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
		const expectedColor = await toast.evaluate(element => {
			const probe = document.createElement('span');
			probe.style.color = 'var(--muted)';
			element.append(probe);
			const color = getComputedStyle(probe).color;
			probe.remove();
			return color;
		});
		await expect(progressCopy).toHaveCSS('color', expectedColor);
	}
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await expect(toast.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');
	await page.evaluate(() => globalThis.__setSoundscaperPluginScanProgress(0.5));
	await expect(toast.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');
	const tracksBefore = Number(await editor.getAttribute('data-track-count'));
	await chooseNestedCommandAction(page, editor, 'Tracks', ['Add new track', 'Audio track']);
	await expect(editor).toHaveAttribute('data-track-count', String(tracksBefore + 1));
	await chooseCommandAction(page, editor, 'Edit', 'Undo');
	await expect(editor).toHaveAttribute('data-track-count', String(tracksBefore));
	await toast.getByRole('link', { name: 'Scanning preferences', exact: true }).click();
	const preferences = page.getByRole('dialog', { name: 'Editor preferences', exact: true });
	await expect(preferences.getByRole('tab', { name: /Effects$/u })).toHaveAttribute('aria-selected', 'true');
	const enabled = preferences.getByRole('checkbox', { name: 'Enable plugin scanning', exact: true });
	await expect(enabled).toBeEnabled();
	await enabled.uncheck();
	await expect(editor.getByRole('region', { name: 'Plugin scan cancelled', exact: true })).toBeVisible();
	await expect.poll(() => page.evaluate(() => globalThis.__soundscaperNativeRuntimeCalls))
		.toEqual(['scan:vst3:system-vst3', 'scan-cancelled']);
	await preferences.getByRole('button', { name: 'Close', exact: true }).filter({ hasText: /^Close$/u }).click();
	await chooseCommandAction(page, editor, 'Edit', 'Preferences');
	await preferences.getByRole('tab', { name: /Effects$/u }).click();
	await expect(enabled).not.toBeChecked();
});

test('startup scan continues after closing preferences and reports completion', async ({ page }) => {
	await installNativeServicesFixture(page, false, false, true, { startup: true });
	const editor = await bootEditor(page, '/embed/en/');
	const toast = editor.getByRole('region', { name: 'Scanning for plugins', exact: true });
	await toast.getByRole('link', { name: 'Scanning preferences', exact: true }).click();
	const preferences = page.getByRole('dialog', { name: 'Editor preferences', exact: true });
	await expect(preferences.getByRole('button', { name: 'Scanning', exact: true })).toBeDisabled();
	await preferences.getByRole('button', { name: 'Close', exact: true }).filter({ hasText: /^Close$/u }).click();
	await expect(toast).toBeVisible();
	await page.evaluate(() => globalThis.__completeSoundscaperPluginScan());
	await expect(toast).toContainText('1 of 2 folders scanned');
	await expect.poll(() => page.evaluate(() => globalThis.__soundscaperNativeRuntimeCalls))
		.toEqual(['scan:vst3:system-vst3', 'scan:vst3:custom-vst3']);
	await page.evaluate(() => globalThis.__completeSoundscaperPluginScan());
	const complete = editor.getByRole('region', { name: 'Plugin scan complete', exact: true });
	await complete.getByRole('link', { name: 'Open Plugin Manager', exact: true }).click();
	await expect(page.getByRole('dialog', { name: 'Plugin Manager', exact: true })).toBeVisible();
});

test('a saved disabled desktop startup setting starts no scan or toast', async ({ page }) => {
	await installNativeServicesFixture(page, false, false, true, { startup: true, disabled: true });
	const editor = await bootEditor(page, '/embed/en/');
	await chooseCommandAction(page, editor, 'Edit', 'Preferences');
	const preferences = page.getByRole('dialog', { name: 'Editor preferences', exact: true });
	await preferences.getByRole('tab', { name: /Effects$/u }).click();
	await expect(preferences.getByRole('checkbox', { name: 'Enable plugin scanning', exact: true })).not.toBeChecked();
	await expect.poll(() => page.evaluate(() => globalThis.__soundscaperNativeRuntimeCalls)).toEqual([]);
	await expect(editor.getByRole('region', { name: 'Scanning for plugins', exact: true })).toHaveCount(0);
});

test('failed scans remain visible in preferences and the manager, with a retry action', async ({ page }) => {
	await installNativeServicesFixture(page, false, false, true, { startup: true });
	const editor = await bootEditor(page, '/embed/en/');
	await expect(editor.getByRole('region', { name: 'Scanning for plugins', exact: true })).toBeVisible();
	await page.evaluate(() => globalThis.__failSoundscaperPluginScan());
	await expect.poll(() => page.evaluate(() => globalThis.__soundscaperNativeRuntimeCalls.length)).toBe(2);
	await page.evaluate(() => globalThis.__completeSoundscaperPluginScan());
	const toast = editor.getByRole('region', { name: 'Plugin scan completed with errors', exact: true });
	await expect(toast).toContainText('System VST3 folder: The scanner crashed.');
	await toast.getByRole('link', { name: 'Open Plugin Manager', exact: true }).click();
	const manager = page.getByRole('dialog', { name: 'Plugin Manager', exact: true });
	await expect(manager.getByRole('alert')).toContainText('System VST3 folder: The scanner crashed.');
	await manager.getByRole('button', { name: 'Close', exact: true }).filter({ hasText: /^Close$/u }).click();
	await chooseCommandAction(page, editor, 'Edit', 'Preferences');
	const preferences = page.getByRole('dialog', { name: 'Editor preferences', exact: true });
	await preferences.getByRole('tab', { name: /Effects$/u }).click();
	await expect(preferences.getByRole('alert')).toContainText('System VST3 folder: The scanner crashed.');
	await expect(preferences.getByRole('button', { name: 'Scan for plugins', exact: true })).toBeEnabled();
	await preferences.getByRole('button', { name: 'Close', exact: true }).filter({ hasText: /^Close$/u }).click();
	const effects = await openNestedCommandMenu(page, editor, 'Effect', []);
	await expect(getMenuItem(effects, 'Audio Plugins')).toHaveCount(0);
	await getMenuItem(effects, 'Plugin Manager').click();
	await expect(manager.getByRole('alert')).toContainText('System VST3 folder: The scanner crashed.');
	await expect(manager.getByRole('button', { name: 'Scan for plugins', exact: true })).toBeEnabled();
	await manager.getByRole('button', { name: /^Clear and rescan:/u }).click();
	await expect(manager.getByRole('button', { name: 'Scanning', exact: true })).toBeDisabled();
	await page.evaluate(() => globalThis.__completeSoundscaperPluginScan());
	await expect.poll(() => page.evaluate(() => globalThis.__soundscaperNativeRuntimeCalls.filter((call) => call.startsWith('scan:')).length)).toBe(4);
	await page.evaluate(() => globalThis.__completeSoundscaperPluginScan());
	await expect(manager.getByRole('alert')).toHaveCount(0);
	await expect(manager.getByRole('button', { name: /^Clear and rescan:/u })).toHaveCount(0);
	await expect(manager.getByText('Plugin scan complete', { exact: true })).toBeVisible();
});

test('factory settings restore plugin scanning and common folders', async ({ page }) => {
	await installNativeServicesFixture(page, false, false, true);
	const editor = await bootEditor(page, '/embed/en/');
	await chooseCommandAction(page, editor, 'Help', 'Revert to factory settings');
	const confirm = page.getByRole('dialog', { name: 'Revert to factory settings', exact: true });
	await confirm.getByRole('button', { name: 'Revert settings', exact: true }).click();
	await expect(confirm).toHaveCount(0);
	await chooseCommandAction(page, editor, 'Edit', 'Preferences');
	const preferences = page.getByRole('dialog', { name: 'Editor preferences', exact: true });
	await preferences.getByRole('tab', { name: /Effects$/u }).click();
	await expect(preferences.getByRole('checkbox', { name: 'Enable plugin scanning', exact: true })).toBeChecked();
	await expect(preferences.getByRole('checkbox', { name: 'System VST3 folder', exact: true })).toBeChecked();
	await expect(preferences.getByRole('button', { name: 'Scan for plugins', exact: true })).toBeEnabled();
});

async function installNativeServicesFixture(page, withPlugins = false, withNativeAudio = false, withPluginFolders = false, startupOptions = {}) {
	await installDesktopSpeedWarmupManifest(page);
	await page.addInitScript(({ includePlugins, includeNativeAudio, includePluginFolders, startup, startupDisabled, bridgeSupported, wineSupported }) => {
		// The desktop grants microphone access automatically. This host-picker
		// fixture never records; avoid waiting for a browser permission prompt.
		if (includeNativeAudio) Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
			configurable: true, value: async () => new MediaStream(),
		});
		const runtimeCalls = [];
		globalThis.__nativeHostOpenRequests = [];
		const nativeSessions = new Map();
		let nextNativeSession = 0;
		let probeCount = 0;
		const unavailablePayload = Object.freeze({
			status: 'unavailable', reason: 'not-built', detail: 'Fixture professional payload is unavailable',
		});
		const audio = Object.freeze({
			enabled: includeNativeAudio, quarantined: false,
			payload: includeNativeAudio
				? Object.freeze({ status: 'available', reason: null, detail: '' }) : unavailablePayload,
			backends: Object.freeze(includeNativeAudio ? ['alsa', 'pipewire'] : []),
		});
		const quarantine = Object.freeze({
			loaded: true, degraded: false, records: Object.freeze([]), pendingFaults: 0,
		});
		let plugins = Object.freeze({
			enabled: startup && !startupDisabled, quarantined: false,
			payload: Object.freeze(includePluginFolders ? { status: 'available', reason: null } : { status: 'unavailable', reason: 'not-built' }),
			formats: Object.freeze([]),
			consent: Object.freeze({ ...(wineSupported ? { linuxWineVst3: { supported: true, enabled: false,
				bridgeAvailable: true, state: 'unavailable', location: null, version: null } } : {}), ...(bridgeSupported ? { windowsX86Vst2: { supported: true, enabled: true } } : {}), scanningEnabled: false, formats: Object.freeze(includePluginFolders ? [
				{ format: 'vst3', supported: true, granted: startup, roots: [
					{ rootId: 'system-vst3', origin: 'standard', name: 'System VST3 folder', admitted: startup },
					...(startup ? [{ rootId: 'custom-vst3', origin: 'custom', name: 'Custom VST3 folder', admitted: true }] : []),
				] },
				{ format: 'au', supported: false, granted: false, roots: [] },
			] : []) }),
			quarantine,
		});
		let finishScan = null;
		globalThis.__setSoundscaperPluginScanProgress = (progress) => { plugins = { ...plugins, scanProgress: { format: 'vst3', progress } }; };
		globalThis.__failSoundscaperPluginScan = () => {
			plugins = { ...plugins, quarantine: { ...quarantine,
				records: [{ digest: 'a'.repeat(64), scope: 'scanner', kind: 'crash', quarantinedAt: 1 }] } };
			finishScan?.({ status: 'failed', code: 'helper-failed', message: 'The scanner crashed. Clear this scan location in Plugin Manager, then scan again.' });
		};
		globalThis.__completeSoundscaperPluginScan = () => { finishScan?.({ status: 'described', scan: { format: 'vst3', status: 'scanned', detail: '', entries: [] } }); };
		let registry = { entries: includePlugins ? [
			{ entryId: 'echo', format: 'VST3', name: 'Echo', vendor: 'Fixture', eligible: false,
				ineligibleReason: 'allowance-required', installations: [{ installationId: 'echo-install',
					version: '1.0', allowed: false, selected: true, quarantined: false }] },
			{ entryId: 'gain', format: 'LV2', name: 'Gain', vendor: 'Fixture', eligible: true,
				ineligibleReason: null, installations: [{ installationId: 'gain-install',
					version: '2.0', allowed: true, selected: true, quarantined: false }] },
			{ entryId: 'broken', format: 'VST2', name: 'Broken', vendor: 'Fixture', eligible: false,
				ineligibleReason: 'incompatible', installations: [{ installationId: 'broken-install',
					version: '0', allowed: false, selected: true, quarantined: false }] },
		] : [] };
		const refused = async (name) => {
			runtimeCalls.push(name);
			throw new Error(`Default-off fixture must not call ${name}.`);
		};
		Object.defineProperty(globalThis, '__soundscaperNativeRuntimeCalls', {
			configurable: true, value: runtimeCalls,
		});
		Object.defineProperty(globalThis, '__soundscaperNativeProbeCount', {
			configurable: true, get: () => probeCount,
		});
		const bridge = Object.freeze({
			getExternalFfmpegStatus: async () => ({ state: 'unconfigured', location: null, version: null, detail: '', canInstall: false, canBrowse: false, canClear: false }),
			getEnvironment: async () => null,
			signalReady: async () => undefined,
			onMenuCommand: () => () => undefined,
			onOpenProject: () => () => undefined,
			onCloseRequested: () => () => undefined,
			onWindowStateChanged: () => () => undefined,
			readNativeTierControls: async () => Object.freeze({
				probeHelperEnabled: false, probeHelperQuarantined: false,
				audioHelperEnabled: false, audioHelperQuarantined: false,
				nativeEffectDiscoveryEnabled: plugins.enabled,
			}),
			applyNativeTierControl: async ({ action, enabled }) => {
				if (!includePluginFolders || action !== 'set-native-effect-discovery-enabled') throw new Error('No fixture tier control is changed.');
				plugins = { ...plugins, enabled };
				if (!enabled && finishScan) {
					runtimeCalls.push('scan-cancelled');
					finishScan({ status: 'failed', code: 'helper-cancelled', message: 'Scan cancelled.' });
				}
				return { probeHelperEnabled: false, probeHelperQuarantined: false,
					audioHelperEnabled: false, audioHelperQuarantined: false, nativeEffectDiscoveryEnabled: enabled };
			},
			nativeAudioHelperAvailability: async () => { probeCount += 1; return audio; },
			setNativeAudioHelperEnabled: async () => includeNativeAudio,
			describeNativeAudioBackend: async ({ backend }) => {
				if (!includeNativeAudio) return refused('describeNativeAudioBackend');
				runtimeCalls.push(`describeNativeAudioBackend:${backend}`);
				return Object.freeze({
					status: 'described',
					inventory: Object.freeze({
						backend, status: 'ready', detail: '',
						devices: Object.freeze([Object.freeze({
							handle: 'studio-interface', label: backend === 'pipewire' ? 'PipeWire interface' : 'Studio interface',
							direction: 'duplex', channelCount: 8, isDefault: false,
						})]),
					}),
				});
			},
			nativePluginAvailability: async () => plugins,
			clearNativePluginQuarantine: async ({ digest, clearance }) => {
				runtimeCalls.push(`clear:${clearance}`);
				plugins = { ...plugins, quarantine: { ...plugins.quarantine,
					records: plugins.quarantine.records.filter((record) => record.digest !== digest) } };
				return { cleared: true };
			},
			setNativePluginConsent: async ({ format, action, rootId = '' }) => {
				if (!includePluginFolders) return refused('setNativePluginConsent');
				runtimeCalls.push(`consent:${format}:${action}:${rootId}`);
				if (wineSupported && ['enable-wine-vst3', 'disable-wine-vst3', 'rescan-wine', 'browse-wine', 'clear-wine'].includes(action)) {
					const wine = plugins.consent.linuxWineVst3;
					plugins = { ...plugins, consent: { ...plugins.consent, linuxWineVst3: {
						...wine, enabled: action === 'enable-wine-vst3' ? true : action === 'disable-wine-vst3' ? false : wine.enabled,
						...(['rescan-wine', 'browse-wine', 'clear-wine'].includes(action) ? {
							state: 'ready', location: action === 'browse-wine' ? '/opt/custom/wine' : '/usr/bin/wine', version: '11.22.0',
						} : {}),
					} } };
					return;
				}
				if (action === 'enable-x86-vst2' || action === 'disable-x86-vst2') {
					plugins = { ...plugins, consent: { ...plugins.consent, windowsX86Vst2: { supported: true, enabled: action === 'enable-x86-vst2' } } };
					return;
				}
				const formats = plugins.consent.formats.map((entry) => {
					if (entry.format !== format) return entry;
					if (action === 'grant') return { ...entry, granted: true };
					if (action === 'add-custom-root') return { ...entry, roots: [...entry.roots,
						{ rootId: 'custom-vst3', origin: 'custom', name: 'plugins', displayPath: '/opt/vendor/plugins', admitted: true }] };
					return { ...entry, roots: entry.roots.flatMap((root) => root.rootId !== rootId ? [root]
						: action === 'remove-root' && root.origin === 'custom' ? [] : [{ ...root, admitted: action === 'add-standard-root' }]) };
				});
				plugins = { ...plugins, consent: { ...plugins.consent, formats, scanningEnabled: formats.some((entry) => entry.granted && entry.roots.some((root) => root.admitted)) } };
			},
			scanNativePlugins: async ({ format, rootId }) => {
				if (!includePluginFolders) return refused('scanNativePlugins');
				runtimeCalls.push(`scan:${format}:${rootId}`);
				if (startup) {
					plugins = { ...plugins, scanProgress: { format, progress: null } };
					const result = await new Promise((resolve) => { finishScan = resolve; });
					finishScan = null;
					plugins = { ...plugins, scanProgress: null };
					return result;
				}
				return { status: 'described', scan: { format, status: 'complete', detail: '', entries: [] } };
			},
			listNativePlugins: async () => registry,
			nativePluginScanProgress: async () => ({ enabled: plugins.enabled, scanProgress: plugins.scanProgress }),
			openNativeAudioSession: async (request) => {
				globalThis.__nativeHostOpenRequests.push(request);
				const { backend, deviceHandle } = request.candidates[0];
				if (backend !== 'alsa') return { status: 'refused', message: 'Fixture audio device is unavailable' };
				const sessionId = `fixture-audio-${++nextNativeSession}`;
				nativeSessions.set(sessionId, { request, port: null });
				return { status: 'opened', sessionId, backend, deviceHandle };
			},
			bindNativeAudioSession: async ({ sessionId, queueCapacity }) => {
				const session = nativeSessions.get(sessionId);
				if (!session) return refused('bindNativeAudioSession');
				const { sampleRate, channelCount, periodFrames } = session.request;
				const { port1, port2 } = new MessageChannel();
				session.port = port1;
				port1.onmessage = ({ data }) => {
					if (data.kind !== 'capture-credit' && data.kind !== 'audio') return;
					const kind = data.kind === 'capture-credit' ? 'audio' : 'return';
					port1.postMessage({ ...data, kind, status: 'ok', framesTransferred: data.frameCount },
						data.channels.map(channel => channel.buffer));
				};
				window.postMessage({ type: 'soundscaper-native-realtime-port-v1', offer: {
					sessionId, protocolVersion: 1, generation: 1, sampleFormat: 'f32-planar',
					sampleRate, channelCount, frameCount: periodFrames, queueCapacity, startFrame: 0,
				} }, location.origin, [port2]);
				return { status: 'bound' };
			},
			nativeAudioSessionStatus: () => refused('nativeAudioSessionStatus'),
			calibrateNativeAudioSession: () => refused('calibrateNativeAudioSession'),
			reportNativeAudioSessionTransfer: async () => {},
			reportNativeAudioSessionLoss: async () => {},
			closeNativeAudioSession: async ({ sessionId }) => {
				nativeSessions.get(sessionId)?.port?.close();
				return nativeSessions.delete(sessionId);
			},
			setNativePluginInstallationAllowed: async ({ installationId, allowed }) => {
				runtimeCalls.push(`allowance:${installationId}:${String(allowed)}`);
				registry = { entries: registry.entries.map((entry) => ({ ...entry,
					installations: entry.installations.map((installation) => installation.installationId === installationId
						? { ...installation, allowed } : installation),
				})) };
				return registry;
			},
			selectNativePluginInstallation: () => refused('selectNativePluginInstallation'),
			instantiateNativePlugin: () => refused('instantiateNativePlugin'),
			runNativePluginOffline: () => refused('runNativePluginOffline'),
			setNativePluginBypassed: () => refused('setNativePluginBypassed'),
			persistNativePluginState: () => refused('persistNativePluginState'),
			restoreNativePluginState: () => refused('restoreNativePluginState'),
			openNativePluginVendorUi: () => refused('openNativePluginVendorUi'),
			closeNativePluginVendorUi: () => refused('closeNativePluginVendorUi'),
			closeNativePluginInstance: () => refused('closeNativePluginInstance'),
		});
		const surface = Object.freeze({ v1: bridge });
		Object.defineProperty(globalThis, 'soundscaperDesktop', { configurable: true, value: surface });
	}, { includePlugins: withPlugins, includeNativeAudio: withNativeAudio, includePluginFolders: withPluginFolders,
		startup: startupOptions.startup === true, startupDisabled: startupOptions.disabled === true, bridgeSupported: startupOptions.bridge === true, wineSupported: startupOptions.wine === true });
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { strToU8, zipSync } from 'fflate';
import type { Locator, Page } from 'playwright-core';

import { wavFixture, waveData } from '../../native/soundscaper-tracktion/tests/wave_fixture.ts';

type MixerRenderWindow = Window & { tracktionMixerRender?: Blob };

async function assertFitsWidth(locator: Locator, label: string): Promise<void> {
	const { left, right, viewport } = await locator.evaluate((element) => {
		const { left, right } = element.getBoundingClientRect();
		return { left, right, viewport: element.ownerDocument.documentElement.clientWidth };
	});
	assert.ok(left >= -1 && right <= viewport + 1, `${label} extends past the ${viewport}px viewport (${left}–${right}px)`);
}

async function assertWorkspaceLabelWraps(locator: Locator, label: string): Promise<void> {
	await locator.waitFor();
	const fits = await locator.evaluate((element) => {
		const workspace = element.closest('.tracktion-editor');
		if (!workspace || workspace.scrollWidth > workspace.clientWidth + 1) return false;
		const { left, right } = workspace.getBoundingClientRect();
		const text = document.createRange();
		text.selectNodeContents(element);
		return Array.from(text.getClientRects()).every((rect) => rect.left >= left - 1 && rect.right <= right + 1);
	});
	assert.ok(fits, `${label} should wrap inside the workspace without horizontal scrolling`);
}

export async function verifyTracktionScrollableMenus(page: Page, site: URL): Promise<void> {
	await page.goto(site.href);
	const editor = page.locator('.tracktion-editor');
	const nav = editor.getByRole('navigation', { name: 'Application menu', exact: true });
	const editing = nav.getByText('Editing tools', { exact: true });
	const add = nav.getByRole('button', { name: 'Add track', exact: true });
	const undo = nav.getByRole('button', { name: 'Undo', exact: true });
	const redo = nav.getByRole('button', { name: 'Redo', exact: true });
	const track = editor.getByRole('combobox', { name: 'Track', exact: true });
	const idle = editor.locator('main[aria-busy=false]');
	const title = `FieldRecordings-2026-11-28-${'WinterStormNightExterior'.repeat(4)}`;
	await editor.getByRole('heading', { name: 'Soundscaper Tracktion', exact: true }).waitFor();
	await nav.getByText('File', { exact: true }).click();
	await Promise.all([
		page.waitForEvent('dialog').then((dialog) => dialog.accept(title)),
		nav.getByRole('button', { name: 'New project', exact: true }).click(),
	]);
	await assertWorkspaceLabelWraps(editor.getByRole('heading', { name: title, exact: true }), 'The project title');
	await editing.click();
	await add.click();
	await track.getByRole('option').nth(1).waitFor({ state: 'attached' });
	await idle.waitFor();
	await editing.click();
	assert.equal(await undo.isEnabled(), true);
	const visible = await add.boundingBox();
	assert.ok(visible);
	await page.mouse.move(visible.x + visible.width / 2, visible.y + visible.height / 2);
	await page.mouse.wheel(0, 650);
	// Locator.click() can scroll clipping ancestors that a user's wheel cannot.
	const location = await page.waitForFunction((button) => {
		const { x, y, width, height } = button.getBoundingClientRect();
		const point = { x: x + width / 2, y: y + height / 2 };
		return button.contains(button.ownerDocument.elementFromPoint(point.x, point.y)) ? point : null;
	}, await undo.elementHandle(), { timeout: 2_000 });
	const point = await location.jsonValue();
	assert.ok(point, 'wheel scrolling makes Undo reachable');
	await page.mouse.click(point.x, point.y);
	await track.getByRole('option').nth(1).waitFor({ state: 'detached' });
	await idle.waitFor();

	await editing.focus();
	await page.keyboard.press('Enter');
	for (let remaining = await editing.locator('..').getByRole('button').count(); remaining > 0; remaining -= 1) {
		await page.keyboard.press('Tab');
		if (await redo.evaluate((button) => button === button.ownerDocument.activeElement)) break;
	}
	assert.equal(await redo.evaluate((button) => button === button.ownerDocument.activeElement), true);
	await page.keyboard.press('Enter');
	await track.getByRole('option').nth(1).waitFor({ state: 'attached' });
	await idle.waitFor();

	const transport = nav.getByText('Playback and recording', { exact: true });
	const transportMenu = transport.locator('..');
	await transport.focus();
	await page.keyboard.press('Enter');
	for (let remaining = await transportMenu.getByRole('button').count() + 1; remaining > 0; remaining -= 1) {
		await page.keyboard.press('Tab');
		if (await track.evaluate((control) => control === control.ownerDocument.activeElement)) break;
	}
	assert.equal(await track.evaluate((control) => control === control.ownerDocument.activeElement), true);
	assert.notEqual(await transportMenu.getAttribute('open'), null);
	await page.keyboard.press('Escape');
	assert.equal(await transportMenu.getAttribute('open'), null, 'Escape dismisses a menu after Tab moves to the workspace');
	assert.equal(await track.evaluate((control) => control === control.ownerDocument.activeElement), true);
	await verifyAutomationOnlyRangeDelete(page, nav, editing, title);
	await verifyTrackKeyboardSelection(page, nav, editing, track, title);
}

async function verifyTrackKeyboardSelection(page: Page, nav: Locator, editing: Locator, track: Locator, title: string): Promise<void> {
	const file = nav.getByText('File', { exact: true });
	const tone = 'Interstate88_NightExterior_HeavyRain_RoofAccess_Take014_BoomMidSide_UNMIXED_20261128_234105_7c73afae05604dacb478a5b60da930ca';
	const item = page.getByRole('list', { name: 'Audio clips', exact: true }).getByText(`${tone} (0–512)`, { exact: true });
	const idle = page.locator('.tracktion-editor main[aria-busy=false]');
	async function choose(summary: Locator, name: string): Promise<void> {
		await summary.click();
		await nav.getByRole('button', { name, exact: true }).click();
	}
	await Promise.all([
		page.waitForEvent('filechooser').then((chooser) => chooser.setFiles({
			name: `${tone}.wav`, mimeType: 'audio/wav', buffer: wavFixture(512),
		})),
		choose(file, 'Import audio'),
	]);
	await assertWorkspaceLabelWraps(item, 'The imported clip name');
	const options = track.getByRole('option');
	const source = await track.inputValue();
	for (const next of [2, 3]) {
		await track.selectOption(source);
		await idle.waitFor();
		await choose(editing, 'Duplicate track');
		await options.nth(next).waitFor({ state: 'attached' });
		await idle.waitFor();
	}
	await choose(file, 'Save project');
	await page.getByRole('status').filter({ hasText: 'All changes saved locally' }).waitFor();
	await choose(file, 'Close project');
	await page.getByRole('heading', { name: 'Soundscaper Tracktion', exact: true }).waitFor();
	await choose(file, 'Open projects');
	await page.getByRole('dialog', { name: 'Local projects', exact: true }).getByRole('button', { name: title, exact: true }).click();
	await page.getByRole('heading', { name: title, exact: true }).waitFor();
	const labels = await options.allTextContents();
	assert.equal(new Set(labels).size, labels.length, 'duplicated tracks have distinct choices after reopening the edit');
	const [, , second, third] = await options.evaluateAll((items) => items.map((item) => item.getAttribute('value')));
	await track.selectOption({ index: 1 });
	await item.waitFor();
	await track.press('ArrowDown');
	await idle.waitFor();
	assert.equal(await track.inputValue(), second);
	assert.equal(await track.evaluate((control) => control === control.ownerDocument.activeElement), true,
		'loading the selected clips keeps keyboard focus on Track');
	await page.keyboard.press('ArrowDown');
	await idle.waitFor();
	assert.equal(await track.inputValue(), third);
	await track.selectOption(source);
	await item.waitFor();
	await idle.waitFor();
	await choose(editing, 'Move clip');
	const move = page.getByRole('dialog', { name: 'Move clip', exact: true });
	const destination = move.getByRole('combobox', { name: 'Destination track', exact: true });
	assert.deepEqual(await destination.getByRole('option').allTextContents(), labels);
	await move.getByRole('button', { name: 'Cancel', exact: true }).click();
}

async function verifyAutomationOnlyRangeDelete(page: Page, nav: Locator, editing: Locator, title: string): Promise<void> {
	const automation = page.getByRole('dialog', { name: 'Track automation', exact: true });
	const points = automation.getByRole('combobox', { name: 'Automation point', exact: true });
	const close = automation.getByRole('button', { name: 'Close', exact: true });
	const idle = page.locator('.tracktion-editor main[aria-busy=false]');
	const file = nav.getByText('File', { exact: true });
	const button = (name: string) => nav.getByRole('button', { name, exact: true });
	async function choose(summary: Locator, name: string): Promise<void> {
		await summary.click();
		await button(name).click();
	}
	async function readPoints(): Promise<string[]> {
		await choose(editing, 'Track automation');
		await automation.waitFor();
		const labels = (await points.getByRole('option').allTextContents()).slice(1);
		await close.click();
		return labels;
	}
	const original = ['768 · -3.000', '1024 · -6.000'];
	const shifted = ['512 · -3.000', '768 · -6.000'];
	await choose(editing, 'Track automation');
	for (const [frame, value] of [['768', '-3'], ['1024', '-6']] as const) {
		await automation.getByRole('spinbutton', { name: 'Frame', exact: true }).fill(frame);
		await automation.getByRole('spinbutton', { name: 'Value', exact: true }).fill(value);
		await automation.getByRole('button', { name: 'Add point', exact: true }).click();
		await points.getByRole('option', { name: `${frame} · ${value}.000`, exact: true }).waitFor({ state: 'attached' });
	}
	await close.click();
	await page.getByText('0 clips', { exact: true }).waitFor();
	await editing.click();
	const remove = button('Delete time range');
	assert.equal(await remove.isEnabled(), true, 'Delete time range can close gaps in tracks with automation only');
	assert.equal(await button('Copy').isEnabled(), false);
	assert.equal(await button('Cut').isEnabled(), false);
	await remove.click();
	const range = page.getByRole('dialog', { name: 'Delete time range', exact: true });
	await range.getByRole('spinbutton', { name: 'Start frame', exact: true }).fill('128');
	await range.getByRole('spinbutton', { name: 'End frame', exact: true }).fill('384');
	await range.getByRole('combobox', { name: 'Delete mode', exact: true }).selectOption({ label: 'Delete and close gap per track' });
	await range.getByRole('button', { name: 'Apply', exact: true }).click();
	await range.waitFor({ state: 'detached' });
	await idle.waitFor();
	assert.deepEqual(await readPoints(), shifted);
	await choose(editing, 'Undo');
	await idle.waitFor();
	assert.deepEqual(await readPoints(), original);
	await choose(editing, 'Redo');
	await idle.waitFor();
	assert.deepEqual(await readPoints(), shifted);

	const selectedTrack = page.getByRole('combobox', { name: 'Track', exact: true });
	const trackId = await selectedTrack.inputValue();
	await choose(file, 'Save project');
	await page.getByRole('status').filter({ hasText: 'All changes saved locally' }).waitFor();
	await choose(file, 'Close project');
	await page.getByRole('heading', { name: 'Soundscaper Tracktion', exact: true }).waitFor();
	await choose(file, 'Open projects');
	const chooser = page.getByRole('dialog', { name: 'Local projects', exact: true });
	await chooser.getByRole('button', { name: title, exact: true }).click();
	await page.getByRole('heading', { name: title, exact: true }).waitFor();
	await selectedTrack.selectOption(trackId);
	await idle.waitFor();
	assert.deepEqual(await readPoints(), shifted);
}

export async function verifyTracktionNarrowMenus(page: Page, site: URL): Promise<void> {
	const nav = page.getByRole('navigation', { name: 'Application menu', exact: true });
	const file = nav.getByText('File', { exact: true });
	const editing = nav.getByText('Editing tools', { exact: true });
	const transport = nav.getByText('Playback and recording', { exact: true });
	const open = nav.getByRole('button', { name: 'Open projects', exact: true });
	const create = nav.getByRole('button', { name: 'New project', exact: true });
	const record = nav.getByRole('button', { name: 'Record onto the active track', exact: true });
	await page.goto(site.href);
	await page.getByRole('heading', { name: 'Soundscaper Tracktion', exact: true }).waitFor();
	for (const [summary, label] of [[file, 'File'], [editing, 'Editing tools'], [transport, 'Playback and recording']] as const) {
		await assertFitsWidth(summary, label);
	}
	await file.tap();
	await assertFitsWidth(open, 'Open projects');
	await open.tap();
	const chooser = page.getByRole('dialog', { name: 'Local projects', exact: true });
	await chooser.getByRole('button', { name: 'Cancel', exact: true }).tap();
	await chooser.waitFor({ state: 'detached' });
	await file.tap();
	const name = `FieldRecordingSession_${'locationNotes_'.repeat(7)}T001`;
	await Promise.all([page.waitForEvent('dialog').then((dialog) => dialog.accept(name)), create.tap()]);
	await assertFitsWidth(page.getByRole('heading', { name, exact: true }), 'The created project');
	await file.tap();
	const track = page.getByRole('combobox', { name: 'Track', exact: true });
	await track.evaluate((element) => {
		element.addEventListener('click', (event) => { element.setAttribute('data-clicked', String(event.isTrusted)); }, { once: true });
	});
	await track.tap();
	assert.equal(await file.locator('..').getAttribute('open'), null);
	assert.equal(await track.getAttribute('data-clicked'), 'true', 'dismissing the menu preserves the touch on the track selector');
	await page.keyboard.press('Escape');
	await transport.tap();
	await assertFitsWidth(record, 'Record onto the active track');
	assert.equal(await record.isEnabled(), true, 'The narrow transport menu exposes an enabled Record action');
	await assertFitsWidth(file, 'File with the transport menu open');
	await transport.tap();
	await verifyNarrowTrimDialog(page, nav, file, editing);
	await verifyNarrowSavedChooser(page, nav, file, name);
	await verifyNarrowMoveRetry(page, nav, editing);
	await verifyNarrowRangeRetry(page, nav, editing);
	await verifyNarrowMixerPrecision(page, nav, file, editing);
	await verifyNarrowAutomationFocus(page, nav, editing);
	await verifyNarrowMixerRetry(page, nav, file, editing);
	await verifyNarrowAutomationPaging(page, nav, editing);
}

async function verifyNarrowAutomationFocus(page: Page, nav: Locator, editing: Locator): Promise<void> {
	await editing.tap();
	await nav.getByRole('button', { name: 'Track automation', exact: true }).tap();
	const dialog = page.getByRole('dialog', { name: 'Track automation', exact: true });
	const point = dialog.getByRole('combobox', { name: 'Automation point', exact: true });
	const frame = dialog.getByRole('spinbutton', { name: 'Frame', exact: true });
	const value = dialog.getByRole('spinbutton', { name: 'Value', exact: true });
	const option = (name: string) => point.getByRole('option', { name, exact: true });
	for (const [at, gain] of [['64', '-6'], ['128', '-3']] as const) {
		await frame.fill(at);
		await value.fill(gain);
		await dialog.getByRole('button', { name: 'Add point', exact: true }).tap();
		await option(`${at} · ${Number(gain).toFixed(3)}`).waitFor({ state: 'attached' });
	}
	await point.selectOption({ label: '64 · -6.000' });
	await frame.fill('160');
	await page.keyboard.press('Enter');
	await option('160 · -6.000').waitFor({ state: 'attached' });
	assert.equal(await point.inputValue(), '1', 'the moved automation point stays selected after reordering');
	assert.equal(await frame.evaluate((element) => element === element.ownerDocument.activeElement), true);
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.type('192');
	await page.keyboard.press('Enter');
	await option('192 · -6.000').waitFor({ state: 'attached' });
	await value.fill('-9');
	await page.keyboard.press('Enter');
	await option('192 · -9.000').waitFor({ state: 'attached' });
	assert.equal(await value.evaluate((element) => element === element.ownerDocument.activeElement), true);
	const parameter = dialog.getByRole('combobox', { name: 'Parameter', exact: true });
	const idle = page.locator('.tracktion-editor main[aria-busy=false]');
	await parameter.focus();
	await page.keyboard.press('ArrowDown');
	await idle.waitFor();
	assert.equal(await parameter.inputValue(), 'pan');
	await page.keyboard.press('ArrowUp');
	await idle.waitFor();
	assert.equal(await parameter.inputValue(), 'gainDb', 'the keyboard can switch parameters again after loading the points');
	await option('192 · -9.000').waitFor({ state: 'attached' });
	await page.keyboard.press('Escape');
	await dialog.waitFor({ state: 'detached' });
}

async function verifyNarrowMixerPrecision(page: Page, nav: Locator, file: Locator, editing: Locator): Promise<void> {
	const sample = wavFixture(512);
	for (let frame = 0; frame < 512; frame += 1) {
		sample.writeInt16LE(28_000, 44 + frame * 4);
		sample.writeInt16LE(-27_000, 46 + frame * 4);
	}
	await file.tap();
	const selection = page.waitForEvent('filechooser').then((picker) => picker.setFiles({
		name: 'Mixer precision.wav', mimeType: 'audio/wav', buffer: sample,
	}));
	await Promise.all([selection, nav.getByRole('button', { name: 'Import audio', exact: true }).tap()]);
	await page.getByText(/^Mixer precision \(/u).waitFor();
	await page.evaluate(() => {
		const create = URL.createObjectURL;
		URL.createObjectURL = (object) => {
			if (object instanceof Blob && object.type === 'audio/wav') (window as MixerRenderWindow).tracktionMixerRender = object;
			return create.call(URL, object);
		};
	});
	const mixer = page.getByRole('dialog', { name: 'Mixer', exact: true });
	const gain = mixer.getByRole('spinbutton', { name: /Gain/u });
	const apply = mixer.getByRole('button', { name: 'Apply', exact: true });
	async function openMixer(): Promise<void> {
		await editing.tap();
		await nav.getByRole('button', { name: 'Mixer', exact: true }).tap();
	}
	async function render(): Promise<Buffer> {
		await page.evaluate(() => { (window as MixerRenderWindow).tracktionMixerRender = undefined; });
		await file.tap();
		await nav.getByRole('button', { name: 'Export mix (WAV)', exact: true }).tap();
		await page.waitForFunction(() => Boolean((window as MixerRenderWindow).tracktionMixerRender));
		return waveData(Buffer.from(await page.evaluate(async () => {
			const rendered = (window as MixerRenderWindow).tracktionMixerRender;
			if (!rendered) throw new Error('Tracktion did not render the mix');
			return Array.from(new Uint8Array(await rendered.arrayBuffer()));
		})));
	}
	await openMixer();
	await gain.fill('-0.00045');
	await apply.tap();
	const precise = await render();
	await openMixer();
	assert.equal(await gain.inputValue(), '0');
	await mixer.getByRole('checkbox', { name: 'Solo', exact: true }).check();
	await apply.tap();
	assert.deepEqual(await render(), precise, 'Solo preserves the untouched fractional gain');
	await openMixer();
	await gain.focus();
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.type('0');
	await apply.tap();
	assert.notDeepEqual(await render(), precise, 'expressly entering zero changes the fractional gain');
}

async function verifyNarrowMixerRetry(page: Page, nav: Locator, file: Locator, editing: Locator): Promise<void> {
	const button = (name: string) => nav.getByRole('button', { name, exact: true });
	const sourcePath = `media/${'a'.repeat(32)}.wav`;
	const points = Array.from({ length: 65 }, (_, index) => `<POINT t="${(index + 1) / 1000}" v="0.5488116145133972" c="0" />`).join('');
	const archive = Buffer.from(zipSync({
		'project.tracktionedit': strToU8(`<EDIT projectID="0/13b96c2" soundscaperProjectSampleRate="48000" alwaysUseRelativePaths="1">
			<TRACK id="1003" name="Authored track">
				<AUDIOCLIP id="1010" name="Tone" source="${sourcePath}" start="0" length="${512 / 48_000}" offset="0" sync="0" />
			</TRACK>
			<TRACK id="1004" name="Paged automation">
				<PLUGIN type="volume" id="1005" enabled="1"><AUTOMATIONCURVE paramID="volume">${points}</AUTOMATIONCURVE></PLUGIN>
			</TRACK>
		</EDIT>`),
		[sourcePath]: wavFixture(512),
	}));
	await file.tap();
	await button('Save project').tap();
	await page.getByRole('status').getByText('All changes saved locally', { exact: true }).waitFor();
	await file.tap();
	await Promise.all([
		page.waitForEvent('filechooser').then((picker) => picker.setFiles({
			name: 'Authored mixer.zip', mimeType: 'application/zip', buffer: archive,
		})),
		button('Open project archive (ZIP)').tap(),
	]);
	await page.getByRole('heading', { name: 'Authored mixer', exact: true }).waitFor();
	await page.getByText('Tone (0–512)', { exact: true }).waitFor();
	await editing.tap();
	await button('Mixer').tap();
	const mixer = page.getByRole('dialog', { name: 'Mixer', exact: true });
	const gain = mixer.getByRole('spinbutton', { name: /Gain/u });
	const mute = mixer.getByRole('checkbox', { name: 'Mute', exact: true });
	await mute.check();
	await gain.fill('-6');
	await page.keyboard.press('Enter');
	const refusal = page.getByRole('alert').getByText('This Tracktion track has no volume and pan plugin', { exact: true });
	await refusal.waitFor();
	assert.equal(await mixer.isVisible(), true, 'a refused mixer change leaves the draft open');
	assert.equal(await gain.inputValue(), '-6');
	assert.equal(await mute.isChecked(), true);
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.type('0');
	assert.equal(await gain.inputValue(), '0');
	await page.keyboard.press('Enter');
	await mixer.waitFor({ state: 'detached' });
	await page.locator('.tracktion-editor main[aria-busy=false]').waitFor();
	assert.equal(await refusal.count(), 0);
	await editing.tap();
	await button('Mixer').tap();
	assert.equal(await mute.isChecked(), true);
	await mixer.getByRole('button', { name: 'Cancel', exact: true }).tap();
}

async function verifyNarrowAutomationPaging(page: Page, nav: Locator, editing: Locator): Promise<void> {
	const idle = page.locator('.tracktion-editor main[aria-busy=false]');
	await page.getByRole('combobox', { name: 'Track', exact: true }).selectOption({ label: 'Paged automation' });
	await idle.waitFor();
	await editing.tap();
	await nav.getByRole('button', { name: 'Track automation', exact: true }).tap();
	const dialog = page.getByRole('dialog', { name: 'Track automation', exact: true });
	const points = dialog.getByRole('combobox', { name: 'Automation point', exact: true }).getByRole('option');
	const next = dialog.getByRole('button', { name: 'Next points', exact: true });
	const previous = dialog.getByRole('button', { name: 'Previous points', exact: true });
	await next.focus();
	for (const start of [1584, 3120, 1584, 48]) {
		await page.keyboard.press('Enter');
		await idle.waitFor();
		assert.equal(await points.nth(1).textContent(), `${start} · -6.000`, 'successive keyboard presses page through the automation points');
		if (start === 3120) assert.equal(await previous.evaluate((button) => button === button.ownerDocument.activeElement), true);
	}
	assert.equal(await next.evaluate((button) => button === button.ownerDocument.activeElement), true);
	await page.keyboard.press('Escape');
	await dialog.waitFor({ state: 'detached' });
}

async function verifyNarrowMoveRetry(page: Page, nav: Locator, editing: Locator): Promise<void> {
	await editing.tap();
	await nav.getByRole('button', { name: 'Move clip', exact: true }).tap();
	const move = page.getByRole('dialog', { name: 'Move clip', exact: true });
	const start = move.getByRole('spinbutton', { name: 'Start frame', exact: true });
	await start.fill('1000000000000');
	await page.keyboard.press('Enter');
	await move.getByRole('alert').filter({ hasText: 'Timeline frame is outside the Edit' }).waitFor();
	assert.equal(await start.evaluate((element) => element === element.ownerDocument.activeElement), true, 'the refused edit retains its frame field focus');
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.type('64');
	await page.keyboard.press('Enter');
	await move.waitFor({ state: 'detached' });
	await page.getByText(/TAKE_001 \(64–832\)$/u).waitFor();
}

async function verifyNarrowRangeRetry(page: Page, nav: Locator, editing: Locator): Promise<void> {
	await editing.tap();
	await nav.getByRole('button', { name: 'Copy', exact: true }).tap();
	const copy = page.getByRole('dialog', { name: 'Copy', exact: true });
	const idle = page.locator('.tracktion-editor main[aria-busy=false]');
	const start = copy.getByRole('spinbutton', { name: 'Start frame', exact: true });
	const end = copy.getByRole('spinbutton', { name: 'End frame', exact: true });
	await start.fill('2000');
	await end.fill('2300');
	await start.focus();
	await page.keyboard.press('Enter');
	await copy.getByRole('alert').getByText('The selected time range contains no audio', { exact: true }).waitFor();
	await idle.waitFor();
	assert.equal(await start.evaluate((element) => element === element.ownerDocument.activeElement), true,
		'the refused range edit keeps keyboard focus on its frame field');
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.type('100');
	assert.equal(await end.inputValue(), '2300');
	await page.keyboard.press('Enter');
	await copy.waitFor({ state: 'detached' });
	await editing.tap();
	await nav.getByRole('button', { name: 'Paste', exact: true }).tap();
	const paste = page.getByRole('dialog', { name: 'Paste', exact: true });
	const destination = paste.getByRole('spinbutton', { name: 'Start frame', exact: true });
	await destination.fill('1000000000000');
	await page.keyboard.press('Enter');
	await paste.getByRole('alert').getByText('Timeline frame is outside the Edit', { exact: true }).waitFor();
	await idle.waitFor();
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.type('1600');
	assert.equal(await destination.inputValue(), '1600', 'keyboard correction reaches the refused Paste frame');
	await page.keyboard.press('Enter');
	await paste.waitFor({ state: 'detached' });
	await page.getByText(/TAKE_001 \(1600–2332\)$/u).waitFor();
	await page.getByText(/TAKE_002 \(2284–3020\)$/u).waitFor();
}

async function verifyNarrowTrimDialog(page: Page, nav: Locator, file: Locator, editing: Locator): Promise<void> {
	const sharedStem = `Field_recording_${'location-project-notes_'.repeat(4)}`;
	const first = `${sharedStem}TAKE_001`;
	const second = `${sharedStem}TAKE_002`;
	for (const [stem, start] of [[first, 0], [second, 768]] as const) {
		await file.tap();
		const selection = page.waitForEvent('filechooser').then((picker) => picker.setFiles({
			name: `${stem}.wav`, mimeType: 'audio/wav', buffer: wavFixture(768),
		}));
		await Promise.all([selection, nav.getByRole('button', { name: 'Import audio', exact: true }).tap()]);
		await page.getByText(`${stem} (${start}–${start + 768})`, { exact: true }).waitFor();
	}
	await editing.tap();
	await nav.getByRole('button', { name: 'Trim clip', exact: true }).tap();
	const trim = page.getByRole('dialog', { name: 'Trim clip', exact: true });
	const clip = trim.getByRole('combobox', { name: 'Clip', exact: true });
	await assertFitsWidth(clip, 'The Clip selector with long source names');
	assert.equal(await trim.evaluate((element) => element.scrollWidth - element.clientWidth), 0);
	const target = `${second} (768–1536)`;
	assert.deepEqual(await clip.getByRole('option').allTextContents(), [`${first} (0–768)`, target]);
	const targetId = await clip.getByRole('option', { name: target, exact: true }).getAttribute('value');
	assert.ok(targetId);
	await clip.selectOption({ value: targetId });
	await trim.getByRole('spinbutton', { name: 'Start frame', exact: true }).fill('784');
	await trim.getByRole('spinbutton', { name: 'End frame', exact: true }).fill('1520');
	await trim.getByRole('button', { name: 'Apply', exact: true }).tap();
	await trim.waitFor({ state: 'detached' });
	await page.getByText(`${second} (784–1520)`, { exact: true }).waitFor();
	await page.getByText(`${first} (0–768)`, { exact: true }).waitFor();
}

async function verifyNarrowSavedChooser(page: Page, nav: Locator, file: Locator, title: string): Promise<void> {
	await file.tap();
	await nav.getByRole('button', { name: 'Save project', exact: true }).tap();
	await page.getByRole('status').filter({ hasText: 'All changes saved locally' }).waitFor();
	await file.tap();
	await nav.getByRole('button', { name: 'Close project', exact: true }).tap();
	await page.getByRole('heading', { name: 'Soundscaper Tracktion', exact: true }).waitFor();
	await file.tap();
	await nav.getByRole('button', { name: 'Open projects', exact: true }).tap();
	const chooser = page.getByRole('dialog', { name: 'Local projects', exact: true });
	const choice = chooser.getByRole('button', { name: title, exact: true });
	await assertFitsWidth(choice, 'The saved project with a long name');
	assert.equal(await chooser.evaluate((element) => element.scrollWidth - element.clientWidth), 0);
	assert.equal(await choice.evaluate((element) => {
		const { left, right } = element.getBoundingClientRect();
		const content = element.ownerDocument.createRange();
		content.selectNodeContents(element);
		const lines = [...content.getClientRects()];
		return lines.length > 1 && lines.every((line) => line.left >= left && line.right <= right);
	}), true, 'The complete saved project name wraps within its button');
	await choice.tap();
	await page.getByRole('heading', { name: title, exact: true }).waitFor();
	await page.getByText(/TAKE_002 \(784–1520\)$/u).waitFor();
}

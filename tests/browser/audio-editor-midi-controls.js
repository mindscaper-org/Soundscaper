/* SPDX-License-Identifier: AGPL-3.0-only */
import { expect } from './audio-editor-test-fixtures.js';

export function pianoRoll(scope) {
	return scope.getByLabel('Piano roll (beta)', { exact: true });
}

export function pianoRollGrid(panel) {
	return panel.locator('.kw-audio-editor__piano-roll-notes > [tabindex="0"]');
}

export async function addMidiNote(panel, x = 4, y = 56) {
	await pianoRollGrid(panel).click({ position: { x, y } });
}

/** Audition playback follows the render worker's close, which can pause Chromium under coverage. */
export async function observeMidiNoteAuditions(page) {
	await page.evaluate(() => {
		const start = AudioBufferSourceNode.prototype.start;
		globalThis.__midiNoteAuditions = 0;
		AudioBufferSourceNode.prototype.start = function (...args) {
			const result = Reflect.apply(start, this, args);
			if (this.buffer?.length === Math.round(this.context.sampleRate * .35)) {
				globalThis.__midiNoteAuditions += 1;
			}
			return result;
		};
	});
	return () => page.evaluate(() => globalThis.__midiNoteAuditions);
}

export function midiInstrument(editor) {
	return editor.locator('[data-track-header][data-selected="true"]').getByRole('combobox', { name: 'Instrument', exact: true });
}

const instruments = {
	square: 'Square', sine: 'Sine', triangle: 'Triangle',
	libadlmidi: 'libADLMIDI (FM reference bank)', fluidsynth: 'FluidSynth (reference bank)',
	'native:gain-install': 'Test Gain', 'native:settings': 'Instrument settings',
};

export function midiInstrumentLabel(value) {
	return instruments[value] ?? value;
}

export async function openMidiOptions(page, trigger) {
	await expect(trigger).toHaveAttribute('aria-expanded', 'false');
	await trigger.click();
	await expect(trigger).toHaveAttribute('aria-expanded', 'true');
	const list = page.getByRole('listbox', { name: await trigger.getAttribute('aria-label'), exact: true });
	await expect(list).toBeVisible();
	return list;
}

export async function selectMidiOption(page, trigger, option) {
	const list = await openMidiOptions(page, trigger);
	const row = typeof option === 'number' ? list.getByRole('option').nth(option)
		: list.getByRole('option', { name: midiInstrumentLabel(option), exact: true });
	await row.click();
}

export async function expectMidiOptionCount(page, trigger, count, name) {
	const list = await openMidiOptions(page, trigger);
	await expect(list.getByRole('option', name ? { name, exact: true } : {})).toHaveCount(count);
	await trigger.press('Escape');
	await expect(list).toBeHidden();
}

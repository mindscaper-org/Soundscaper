/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { zipSync } from 'fflate';
import type { Page } from 'playwright-core';

import { legacySoundscaperArchive } from '../../native/soundscaper-tracktion/tests/legacy_project_fixture.ts';
import { assertTone, legacyMidiArchive } from '../../native/soundscaper-tracktion/tests/midi_fixture.ts';
import { assertSidechainRender, sidechainProjectEntries } from '../../native/soundscaper-tracktion/tests/sidechain_fixture.ts';
import { waveData } from '../../native/soundscaper-tracktion/tests/wave_fixture.ts';

type PlaybackWindow = Window & { tracktionTestAnalyser?: AnalyserNode };

export async function verifyTracktionWebLegacyProject(page: Page, site: URL): Promise<void> {
	const name = 'Previous Mix';
	const imported = page.getByRole('heading', { name, exact: true });
	const clips = page.getByRole('list', { name: 'Audio clips' });
	const button = (name: string) => page.getByRole('button', { name, exact: true });
	const list = page.getByRole('combobox', { name: 'Track', exact: true });
	const converterRequests: string[] = [];
	page.on('request', (request) => {
		if (new URL(request.url()).pathname.endsWith('/tracktion-legacy-archive.js')) converterRequests.push(request.url());
	});

	async function fileAction(label: string): Promise<void> {
		const menu = page.getByText('File', { exact: true });
		if (await menu.locator('..').getAttribute('open') === null) await menu.click();
		await button(label).click();
	}
	async function openArchive(archiveTitle: string, blob: Blob): Promise<void> {
		const buffer = Buffer.from(await blob.arrayBuffer());
		const pick = page.waitForEvent('filechooser').then((chooser) => chooser.setFiles({ name: `${archiveTitle}.sscape`, mimeType: blob.type, buffer }));
		await Promise.all([pick, fileAction('Open Soundscaper project archive')]);
	}
	async function renderMix(): Promise<Buffer> {
		const [download] = await Promise.all([page.waitForEvent('download'), fileAction('Export mix (WAV)')]);
		return waveData(await readFile(await download.path()));
	}

	await page.addInitScript(() => {
		const observed = new Proxy(window.AudioWorkletNode, {
			construct(target, argumentsList) {
				const node = Reflect.construct(target, argumentsList) as AudioWorkletNode;
				const analyser = node.context.createAnalyser();
				node.connect(analyser);
				(window as PlaybackWindow).tracktionTestAnalyser = analyser;
				return node;
			},
		});
		Object.defineProperty(window, 'AudioWorkletNode', { value: observed });
	});
	await page.goto(site.href);
	await page.getByRole('heading', { name: 'Soundscaper Tracktion', exact: true }).waitFor();
	assert.deepEqual(converterRequests, [], 'The startup path defers the legacy archive converter.');
	await openArchive(name, await legacySoundscaperArchive());
	await imported.waitFor();
	assert.equal(converterRequests.length, 1);
	assert.deepEqual(await list.getByRole('option').allTextContents(), ['Drums & keys', 'Second track']);
	await clips.getByText('<Lead> (64–128)', { exact: true }).waitFor();
	const mix = await renderMix();
	assert.equal(mix.length, 128 * 4);
	assert.equal(mix.readInt16LE(63 * 4), 0);
	assert.ok(Math.abs(mix.readInt16LE(64 * 4) - 1536) <= 1);
	assert.ok(Math.abs(mix.readInt16LE(64 * 4 + 2) + 8192) <= 1);

	await page.getByText('Editing tools', { exact: true }).click();
	await button('Move clip').click();
	const move = page.getByRole('dialog', { name: 'Move clip', exact: true });
	await move.getByRole('spinbutton', { name: 'Start frame' }).fill('80');
	await move.getByRole('button', { name: 'Apply' }).click();
	await clips.getByText('<Lead> (80–144)', { exact: true }).waitFor();
	await fileAction('Save project');
	await page.getByRole('status').filter({ hasText: 'All changes saved locally' }).waitFor();
	await page.reload();
	await fileAction('Open projects');
	await page.getByRole('dialog', { name: 'Local projects' }).getByRole('button', { name, exact: true }).click();
	await clips.getByText('<Lead> (80–144)', { exact: true }).waitFor();
	assert.equal(converterRequests.length, 1, 'Reopening the saved Edit uses the native Tracktion loader.');

	await openArchive('Previous Mix with effects', await legacySoundscaperArchive({ effect: true }));
	await page.getByRole('alert').filter({ hasText: 'plug-in or effect state' }).waitFor();
	await imported.waitFor();
	await clips.getByText('<Lead> (80–144)', { exact: true }).waitFor();

	await openArchive('Bus mix', await legacySoundscaperArchive({ bus: true }));
	await page.getByRole('heading', { name: 'Bus mix', exact: true }).waitFor();
	assert.deepEqual(await list.getByRole('option').allTextContents(), ['Drums & keys', 'Second track', 'Music bus']);
	const routed = await renderMix();
	assert.equal(routed.length, 128 * 4);
	assert.ok(Math.abs(routed.readInt16LE(64 * 4) - 768) <= 1);
	assert.ok(Math.abs(routed.readInt16LE(64 * 4 + 2) + 4096) <= 1);

	await fileAction('Save project');
	await page.getByRole('status').filter({ hasText: 'All changes saved locally' }).waitFor();
	await openArchive('Aux mix', await legacySoundscaperArchive({ aux: 'pre-fader' }));
	await page.getByRole('heading', { name: 'Aux mix', exact: true }).waitFor();
	assert.deepEqual(await list.getByRole('option').allTextContents(), ['Drums & keys', 'Second track', 'Parallel return']);
	const auxMix = await renderMix();
	assert.equal(auxMix.length, 128 * 4);
	assert.ok(Math.abs(auxMix.readInt16LE(64 * 4) - 2304) <= 1);

	await fileAction('Save project');
	await page.getByRole('status').filter({ hasText: 'All changes saved locally' }).waitFor();
	await openArchive('MIDI session', await legacyMidiArchive({ pitchBend: true }));
	await clips.getByText('Editable notes (12000–42000)', { exact: true }).waitFor();
	const midiMix = await renderMix();
	assert.equal(midiMix.length, 42_000 * 4);
	assert.ok(midiMix.subarray(0, 17_000 * 4).every((byte) => byte === 0));
	assertTone(midiMix, 19_200, 4_800, 440);
	assertTone(midiMix, 25_200, 4_800, 493.88);
	await page.getByText('Playback and recording', { exact: true }).click();
	await button('Play').click();
	await page.waitForFunction(() => {
		const analyser = (window as PlaybackWindow).tracktionTestAnalyser;
		if (!analyser) return false;
		const samples = new Float32Array(analyser.fftSize);
		analyser.getFloatTimeDomainData(samples);
		return samples.some((sample) => Math.abs(sample) > 0.025);
	});
	await page.getByRole('status').getByText('Stopped', { exact: true }).waitFor();
	await fileAction('Save project');
	await page.getByRole('status').filter({ hasText: 'All changes saved locally' }).waitFor();
	await page.reload();
	await fileAction('Open projects');
	await page.getByRole('dialog', { name: 'Local projects' }).getByRole('button', { name: 'MIDI session', exact: true }).click();
	await clips.getByText('Editable notes (12000–42000)', { exact: true }).waitFor();
	const reopenedMidiMix = await renderMix();
	assert.equal(reopenedMidiMix.length, midiMix.length);
	assert.ok(reopenedMidiMix.subarray(0, 17_000 * 4).every((byte) => byte === 0));
	assertTone(reopenedMidiMix, 19_200, 4_800, 440);
	assertTone(reopenedMidiMix, 25_200, 4_800, 493.88);

	await openArchive('Automated session', await legacySoundscaperArchive({ automation: 'hold' }));
	await page.getByRole('heading', { name: 'Automated session', exact: true }).waitFor();
	const automated = await renderMix();
	assert.equal(automated.length, 48_000 * 4);
	assert.ok(Math.abs(automated.readInt16LE(12_000 * 4) - 4096) <= 1);
	assert.ok(Math.abs(automated.readInt16LE(36_000 * 4) - 2048) <= 1);
	await fileAction('Save project');
	await page.getByRole('status').filter({ hasText: 'All changes saved locally' }).waitFor();

	const archive = Buffer.from(zipSync(sidechainProjectEntries()));
	const picked = page.waitForEvent('filechooser').then((chooser) => chooser.setFiles({
		name: 'Sidechain.zip', mimeType: 'application/zip', buffer: archive,
	}));
	await Promise.all([picked, fileAction('Open project archive (ZIP)')]);
	await page.getByRole('heading', { name: 'Sidechain', exact: true }).waitFor();
	assertSidechainRender(await renderMix());
	await page.evaluate(() => { delete (window as PlaybackWindow).tracktionTestAnalyser; });
	await page.getByText('Playback and recording', { exact: true }).click();
	await button('Play').click();
	await page.waitForFunction(() => {
		const analyser = (window as PlaybackWindow).tracktionTestAnalyser;
		if (!analyser) return false;
		const samples = new Float32Array(analyser.fftSize);
		analyser.getFloatTimeDomainData(samples);
		return samples.every((sample) => sample > 0.015 && sample < 0.020);
	});
}

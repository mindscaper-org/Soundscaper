/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { zipSync } from 'fflate';
import type { Page } from 'playwright-core';

import { sidechainProjectEntries } from '../../native/soundscaper-tracktion/tests/sidechain_fixture.ts';
import { waveData } from '../../native/soundscaper-tracktion/tests/wave_fixture.ts';

async function menuAction(page: Page, menu: string, command: string): Promise<void> {
	const summary = page.getByText(menu, { exact: true });
	if (await summary.locator('..').getAttribute('open') === null) await summary.click();
	await page.getByRole('button', { name: command, exact: true }).click();
}

export async function verifyTracktionRoutingControls(page: Page): Promise<void> {
	const mixer = page.getByRole('dialog', { name: 'Mixer', exact: true });
	const track = page.getByRole('combobox', { name: 'Track', exact: true });
	const output = mixer.getByRole('combobox', { name: 'Track output', exact: true });
	const detector = mixer.getByRole('combobox', { name: 'Sidechain source', exact: true });
	const edit = (command: string) => menuAction(page, 'Editing tools', command);
	async function apply(command: string): Promise<void> {
		await mixer.getByRole('button', { name: command, exact: true }).click();
		await mixer.waitFor({ state: 'detached' });
	}
	await track.selectOption({ label: 'Detector' });
	await page.getByText('Key (0–48000)', { exact: true }).waitFor();
	await edit('Mixer');
	await output.selectOption({ label: 'None' });
	await apply('Set output');

	await track.selectOption({ label: 'Program' });
	await edit('Mixer');
	await detector.selectOption({ label: 'Detector' });
	await mixer.getByRole('spinbutton', { name: 'Level above threshold retained (%)' }).fill('10');
	await mixer.getByRole('spinbutton', { name: 'Attack (ms)' }).fill('3');
	await mixer.getByRole('spinbutton', { name: 'Release (ms)' }).fill('30');
	await apply('Set compressor');
	await edit('Mixer');
	await output.selectOption({ label: 'Detector' });
	await mixer.getByRole('button', { name: 'Set output' }).click();
	await mixer.getByRole('alert').filter({ hasText: 'would create a cycle' }).waitFor();
	await apply('Cancel');

	await edit('Add track');
	await track.selectOption({ label: 'Audio track 3' });
	await edit('Mixer');
	await mixer.getByRole('spinbutton', { name: 'Gain dB', exact: true }).fill('-6');
	await apply('Apply');
	await track.selectOption({ label: 'Program' });
	await edit('Mixer');
	await output.selectOption({ label: 'Audio track 3' });
	await apply('Set output');
}

export function assertTracktionRoutingMix(pcm: Buffer): void {
	assert.equal(pcm.length, 48_000 * 4);
	for (const channelOffset of [0, 2]) {
		for (const [frame, expected] of [[8000, 1026], [24000, 195], [40000, 1026]] as const) {
			const sample = pcm.readInt16LE(frame * 4 + channelOffset);
			assert.ok(Math.abs(sample - expected) <= 1, `Unexpected routed mix sample at ${frame}: ${sample}`);
		}
	}
}

export async function verifyTracktionWebRouting(page: Page, site: URL): Promise<void> {
	const file = (command: string) => menuAction(page, 'File', command);
	async function checkMix(): Promise<void> {
		const [download] = await Promise.all([page.waitForEvent('download'), file('Export mix (WAV)')]);
		assertTracktionRoutingMix(waveData(await readFile(await download.path())));
	}
	await page.goto(site.href);
	const pick = page.waitForEvent('filechooser').then((chooser) => chooser.setFiles({
		name: 'Routing.zip', mimeType: 'application/zip', buffer: Buffer.from(zipSync(sidechainProjectEntries(false))),
	}));
	await Promise.all([pick, file('Open project archive (ZIP)')]);
	await verifyTracktionRoutingControls(page);
	await checkMix();
	await file('Save project');
	await page.getByRole('status').filter({ hasText: 'All changes saved locally' }).waitFor();
	await page.reload();
	await file('Open projects');
	await page.getByRole('dialog', { name: 'Local projects' }).getByRole('button', { name: 'Routing', exact: true }).click();
	await page.getByRole('combobox', { name: 'Track', exact: true }).selectOption({ label: 'Program' });
	await menuAction(page, 'Editing tools', 'Mixer');
	const mixer = page.getByRole('dialog', { name: 'Mixer', exact: true });
	assert.equal(await mixer.getByRole('combobox', { name: 'Track output' }).locator('option:checked').textContent(), 'Audio track 3');
	assert.equal(await mixer.getByRole('combobox', { name: 'Sidechain source' }).locator('option:checked').textContent(), 'Detector');
	await mixer.getByRole('button', { name: 'Cancel', exact: true }).click();
	await checkMix();
}

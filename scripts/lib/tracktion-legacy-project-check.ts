/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { Page } from 'playwright-core';

import { legacySoundscaperArchive } from '../../native/soundscaper-tracktion/tests/legacy_project_fixture.ts';
import { waveData } from '../../native/soundscaper-tracktion/tests/wave_fixture.ts';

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
	async function openArchive(archiveTitle: string, options?: Parameters<typeof legacySoundscaperArchive>[0]): Promise<void> {
		const blob = await legacySoundscaperArchive(options);
		const buffer = Buffer.from(await blob.arrayBuffer());
		const pick = page.waitForEvent('filechooser').then((chooser) => chooser.setFiles({ name: `${archiveTitle}.sscape`, mimeType: blob.type, buffer }));
		await Promise.all([pick, fileAction('Open Soundscaper project archive')]);
	}
	async function renderMix(): Promise<Buffer> {
		const [download] = await Promise.all([page.waitForEvent('download'), fileAction('Export mix (WAV)')]);
		return waveData(await readFile(await download.path()));
	}

	await page.goto(site.href);
	await page.getByRole('heading', { name: 'Soundscaper Tracktion', exact: true }).waitFor();
	assert.deepEqual(converterRequests, [], 'The startup path defers the legacy archive converter.');
	await openArchive(name);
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

	await openArchive('Previous Mix with effects', { effect: true });
	await page.getByRole('alert').filter({ hasText: 'plug-in or effect state' }).waitFor();
	await imported.waitFor();
	await clips.getByText('<Lead> (80–144)', { exact: true }).waitFor();

	await openArchive('Bus mix', { bus: true });
	await page.getByRole('heading', { name: 'Bus mix', exact: true }).waitFor();
	assert.deepEqual(await list.getByRole('option').allTextContents(), ['Drums & keys', 'Second track', 'Music bus']);
	const routed = await renderMix();
	assert.equal(routed.length, 128 * 4);
	assert.ok(Math.abs(routed.readInt16LE(64 * 4) - 768) <= 1);
	assert.ok(Math.abs(routed.readInt16LE(64 * 4 + 2) + 4096) <= 1);
}

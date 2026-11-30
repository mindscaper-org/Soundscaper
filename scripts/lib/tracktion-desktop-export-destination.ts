/* SPDX-License-Identifier: AGPL-3.0-only */

import { randomUUID } from 'node:crypto';
import { readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import type { ElectronApplication, Locator } from 'playwright-core';

export async function publishTracktionDesktopExport(app: ElectronApplication, dialog: Locator, extension = 'wav'): Promise<string> {
	const profile = await app.evaluate(electron => electron.app.getPath('userData'));
	const path = join(profile, `tracktion-export-${randomUUID()}.${extension}`);
	await app.evaluate(({ dialog: native }, filePath) => {
		const choose = native.showSaveDialog;
		native.showSaveDialog = async () => {
			native.showSaveDialog = choose;
			return { canceled: false, filePath };
		};
	}, path);
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	const deadline = performance.now() + 30_000;
	while (performance.now() < deadline) {
		try {
			if ((await stat(path)).size > 0) return path;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
		}
		await setTimeout(25);
	}
	throw new Error(`The native Tracktion export did not publish a file. ${await dialog.innerText({ timeout: 1000 })}`);
}

export async function readTracktionDesktopExport(app: ElectronApplication, dialog: Locator, extension?: string): Promise<Uint8Array<ArrayBuffer>> {
	const path = await publishTracktionDesktopExport(app, dialog, extension);
	try { return Uint8Array.from(await readFile(path)); }
	finally { await rm(path, { force: true }); }
}

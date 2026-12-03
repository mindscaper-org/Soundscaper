/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect } from '../audio-editor-test-fixtures.js';

export async function chooseDropdown(page, group, optionName) {
	await group.getByRole('button').click();
	await page.getByRole('option', { name: optionName, exact: true }).click();
	await expect(group.getByRole('button')).toContainText(optionName);
}

export async function chooseExportFormat(page, dialog, name) {
	const format = dialog.getByRole('group', { name: 'Format', exact: true });
	if (['WAV', 'Broadcast WAV (BWF)', 'BW64 / ADM', 'AIFF'].includes(name)) {
		if (!(await format.getByRole('button').textContent()).includes('Uncompressed audio')) {
			await chooseDropdown(page, format, 'Uncompressed audio');
		}
		await chooseDropdown(page, dialog.getByRole('group', { name: 'Header', exact: true }), name);
		return;
	}
	await chooseDropdown(page, format, name);
}

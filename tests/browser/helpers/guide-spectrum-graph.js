/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect } from '@playwright/test';
import { ANALYSIS_COPY_BY_LOCALE } from '../../../src/common/i18n/analysis-copy.js';

const copy = ANALYSIS_COPY_BY_LOCALE.en;
const fullRange = / · 0–\d+ Hz · -120–0 dB$/u;

export async function runSpectrumGraph(page, entry) {
	const dialog = page.getByRole('dialog', { name: copy.plotSpectrum, exact: true });
	const graph = dialog.getByRole('group', { name: `${copy.plotSpectrum} ·` });
	const button = name => dialog.getByRole('button', { name, exact: true });

	switch (entry.action) {
		case 'peak': {
			const peakReadouts = dialog.getByText(/^Peak frequency: \d[\d.]* Hz · .+ dB$/u);
			await expect(peakReadouts).toHaveCount(1);
			await graph.hover();
			await expect(peakReadouts).toHaveCount(2);
			return;
		}
		case 'zoom-frequency':
			await expect(graph).toHaveAccessibleName(fullRange);
			await button(copy.spectrumZoomFrequency).click();
			await button(copy.spectrumZoomIn).click();
			await expect(graph).toHaveAccessibleName(/ · [1-9]\d*–\d+ Hz · -120–0 dB$/u);
			return;
		case 'reset':
			await button(copy.spectrumResetView).click();
			await expect(graph).toHaveAccessibleName(fullRange);
			return;
		default:
			throw new RangeError(`Unknown spectrum graph action ${entry.action}.`);
	}
}

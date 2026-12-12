/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { ANALYSIS_COPY_BY_LOCALE } from '../../src/common/i18n/analysis-copy.js';
import { SPECTRAL_COPY_BY_LOCALE } from '../../src/common/i18n/spectral-copy.js';
import { GUIDE_FIXTURES } from '../guides/fixtures.mjs';
import { ANALYSIS_GUIDES } from '../guides/soundscaper/analysis.mjs';
import { describeStep, spectrumGraph, validateGuide } from '../guides/steps.mjs';

const copy = ANALYSIS_COPY_BY_LOCALE.en;
const guide = ANALYSIS_GUIDES.find(({ id }) => id === 'plot-a-spectrum');

test('the spectrum how-to replays a passage analysis, peak inspection, frequency zoom and reset', () => {
	validateGuide(guide, GUIDE_FIXTURES);
	const analyzer = guide.steps.findIndex(({ kind }) => kind === 'analyze');
	assert.equal(guide.steps[analyzer - 1].kind, 'select-range');
	assert.equal(guide.steps[analyzer].name, copy.plotSpectrum);
	assert.deepEqual(guide.steps.slice(analyzer + 1).map(({ kind, action }) => [kind, action]), [
		['spectrum-graph', 'peak'], ['spectrum-graph', 'zoom-frequency'], ['spectrum-graph', 'reset'],
	]);
	const instructions = guide.steps.slice(analyzer + 1).map(entry => describeStep(entry, { fixture: id => GUIDE_FIXTURES[id] }));
	assert.ok(instructions[0].includes(`**${copy.spectrumPeak}**`));
	assert.ok(instructions[1].includes(`**${copy.spectrumZoomFrequency}**`));
	assert.ok(instructions[2].includes(`**${copy.spectrumResetView}**`));
	assert.throws(() => spectrumGraph('unknown'), RangeError);
});

test('spectrum reference uses the current labels and links to both analysis workflows', async () => {
	const reference = await readFile(new URL('../src/content/docs/reference/spectrum-graphs.md', import.meta.url), 'utf8');
	assert.match(reference, /^---\ntitle: .+\ndescription: .+\ndiataxis: reference\n/u);
	assert.ok(reference.includes(`**Analyze > ${copy.plotSpectrum}**`));
	assert.ok(reference.includes(`**Analyze > ${copy.analysis}**, **${SPECTRAL_COPY_BY_LOCALE.en.spectrum}**`));
	for (const label of [copy.plotSpectrum, copy.spectrumZoomFrequency, copy.spectrumZoomLevel, copy.spectrumZoomIn,
		copy.spectrumZoomOut, copy.spectrumResetView, copy.spectrumPeak]) {
		assert.ok(reference.includes(label), `missing spectrum control or readout ${label}`);
	}
	assert.ok(reference.includes(copy.spectrumCurveVisibility.replace('{name}', '_track name_')));
	assert.match(reference, /\]\(\/guides\/analysis\/plot-a-spectrum\/\)/u);
	assert.match(reference, /\]\(\/soundscaper\/inspect-live-audio\/\)/u);
});

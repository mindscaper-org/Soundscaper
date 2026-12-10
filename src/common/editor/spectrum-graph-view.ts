/* SPDX-License-Identifier: AGPL-3.0-only */

import { createSpectrumPlotProjector, SPECTRUM_PLOT_COLUMN_WIDTH, SPECTRUM_PLOT_HEIGHT, SPECTRUM_PLOT_WIDTH } from './spectrum-plot-geometry.ts';

type Axis = 'frequency' | 'level';
type Range = readonly [number, number];
export type SpectrumView = Readonly<Record<Axis, Range>>;
export type ReadSpectrumDb = (index: number) => number;
export const DEFAULT_SPECTRUM_VIEW: SpectrumView = { frequency: [0, 1], level: [0, 1] };

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));
const width = ([start, end]: Range): number => end - start;

function fit(start: number, span: number): Range {
	const left = clamp(start, 0, 1 - span);
	return [left, left + span];
}

function zoom(range: Range, factor: number, anchor: number): Range {
	const span = clamp(width(range) / factor, 1 / 64, 1);
	return fit(range[0] + (width(range) - span) * clamp(anchor, 0, 1), span);
}

export function zoomSpectrumView(view: SpectrumView, axis: Axis | 'both', factor: number, anchor = 0.5): SpectrumView {
	return {
		frequency: axis === 'level' ? view.frequency : zoom(view.frequency, factor, anchor),
		level: axis === 'frequency' ? view.level : zoom(view.level, factor, anchor),
	};
}

export function panSpectrumView(view: SpectrumView, x: number, y: number): SpectrumView {
	return { frequency: fit(view.frequency[0] - x * width(view.frequency), width(view.frequency)),
		level: fit(view.level[0] - y * width(view.level), width(view.level)) };
}

export function spectrumBinPosition(index: number, count: number): number {
	return Math.log(Math.max(1, index)) / Math.log(Math.max(2, count - 1));
}

export function spectrumFrequencyAt(position: number, count: number, binHz: number): number {
	return position <= 0 ? 0 : Math.max(2, count - 1) ** position * binHz;
}

export function spectrumLevelPosition(db: number): number {
	return Number.isFinite(db) ? clamp(-db / 120, 0, 1) : 1;
}

export function spectrumPlotPosition(value: number, range: Range): number {
	return (value - range[0]) / width(range);
}

export function nearestSpectrumPeak(count: number, readDb: ReadSpectrumDb, pointerFraction: number, view: SpectrumView): number | null {
	let nearest: number | null = null;
	let distance = Infinity;
	for (let index = 1; index < count; index++) {
		const db = readDb(index);
		if (!(db > -120 && db >= readDb(index - 1) && (index === count - 1 || db > readDb(index + 1)))) continue;
		const x = spectrumPlotPosition(spectrumBinPosition(index, count), view.frequency);
		const y = spectrumPlotPosition(spectrumLevelPosition(db), view.level);
		if (x < 0 || x > 1 || y < 0 || y > 1) continue;
		const nextDistance = Math.abs(x - pointerFraction);
		if (nextDistance < distance) { nearest = index; distance = nextDistance; }
	}
	return nearest;
}

/** Preserve the established full-range projection and use local bin ranges on zoom. */
export function spectrumViewColumns(count: number, readDb: ReadSpectrumDb, view: SpectrumView, fullColumns?: readonly number[]): readonly number[] {
	const { frequency, level } = view;
	const lastColumn = SPECTRUM_PLOT_WIDTH / SPECTRUM_PLOT_COLUMN_WIDTH;
	const fullFrequency = frequency[0] === 0 && frequency[1] === 1;
	if (fullFrequency) return (fullColumns ?? createSpectrumPlotProjector(count)(readDb))
		.map(y => spectrumPlotPosition(y / SPECTRUM_PLOT_HEIGHT, level) * SPECTRUM_PLOT_HEIGHT);
	const maxBin = Math.max(2, count - 1);
	const step = width(frequency) / lastColumn;
	return Array.from({ length: lastColumn + 1 }, (_, column) => {
		const center = frequency[0] + column * step;
		const start = Math.max(0, Math.round(maxBin ** (center - step / 2)));
		const end = Math.min(count, Math.max(start + 1, Math.round(maxBin ** (center + step / 2))));
		let peak = -120;
		for (let index = start; index < end; index++) {
			const db = readDb(index);
			if (Number.isFinite(db)) peak = Math.max(peak, db);
		}
		return spectrumPlotPosition(spectrumLevelPosition(peak), level) * SPECTRUM_PLOT_HEIGHT;
	});
}

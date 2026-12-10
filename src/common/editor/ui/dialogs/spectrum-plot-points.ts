/* SPDX-License-Identifier: AGPL-3.0-only */

import { useMemo } from 'react';
import { spectrumViewColumns, type ReadSpectrumDb, type SpectrumView } from '../../spectrum-graph-view.ts';
import { SPECTRUM_PLOT_COLUMN_WIDTH } from '../../spectrum-plot-geometry.ts';

interface SpectrumPlotInput {
	readonly count: number;
	readonly readDb: ReadSpectrumDb;
	readonly columns?: readonly number[];
}

export function useSpectrumViewColumns<Curve extends SpectrumPlotInput>(curves: readonly Curve[], view: SpectrumView) {
	return useMemo(() => curves.map(curve => ({ ...curve,
		points: spectrumViewColumns(curve.count, curve.readDb, view, curve.columns),
	})), [curves, view]);
}

export function spectrumPlotPoints(columns: readonly number[]): string {
	return columns.map((y, index) => `${index * SPECTRUM_PLOT_COLUMN_WIDTH},${y}`).join(' ');
}

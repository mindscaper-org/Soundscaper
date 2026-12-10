/* SPDX-License-Identifier: AGPL-3.0-only */

import { useEffect, useRef, useState, type CSSProperties, type Dispatch, type PointerEvent, type SetStateAction } from 'react';
import { SPECTRUM_PLOT_COLUMN_WIDTH as COLUMN, SPECTRUM_PLOT_HEIGHT as HEIGHT, SPECTRUM_PLOT_WIDTH as WIDTH } from '../../spectrum-plot-geometry.ts';
import { DEFAULT_SPECTRUM_VIEW, nearestSpectrumPeak, panSpectrumView, spectrumBinPosition, spectrumFrequencyAt, spectrumLevelPosition,
	spectrumPlotPosition, zoomSpectrumView, type ReadSpectrumDb, type SpectrumView } from '../../spectrum-graph-view.ts';
import { spectrumPlotPoints, useSpectrumViewColumns } from '../dialogs/spectrum-plot-points.ts';
import { formatLocalizedTemplate } from '../localization-template.ts';
import { formatDb } from './inspector-helpers.ts';

export interface SpectrumGraphCurve {
	readonly id: string;
	readonly name: string;
	readonly colorToken?: `--clip-${string}-header`;
	readonly count: number;
	readonly readDb: ReadSpectrumDb;
	readonly columns?: readonly number[];
	readonly peak: Readonly<{ frequency: number; db: number }> | null;
}

type Copy = Readonly<Record<string, string>>;

export function spectrumCurveStyle(curve: SpectrumGraphCurve) {
	return curve.colorToken ? { '--spectrum-color': `var(${curve.colorToken})` } as CSSProperties : undefined;
}

export function SpectrumGraph({ curves, target, binHz, copy, view, setView, canvas, live }: {
	readonly curves: readonly SpectrumGraphCurve[];
	readonly target?: SpectrumGraphCurve;
	readonly binHz: number;
	readonly copy: Copy;
	readonly view: SpectrumView;
	readonly setView: Dispatch<SetStateAction<SpectrumView>>;
	readonly canvas: boolean;
	readonly live: boolean;
}) {
	const surface = useRef<HTMLDivElement>(null);
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const drag = useRef<{ id: number; x: number; y: number } | null>(null);
	const [pointer, setPointer] = useState<number | null>(null);
	const [axis, setAxis] = useState<'both' | 'frequency' | 'level'>('both');
	const plots = useSpectrumViewColumns(curves, view);
	const index = target && pointer !== null ? nearestSpectrumPeak(target.count, target.readDb, pointer, view) : null;
	const peak = target && index !== null ? {
		frequency: index * binHz, db: target.readDb(index),
		x: spectrumPlotPosition(spectrumBinPosition(index, target.count), view.frequency),
		y: spectrumPlotPosition(spectrumLevelPosition(target.readDb(index)), view.level),
	} : null;
	const binCount = target?.count || 0;
	const chartLabel = canvas ? copy.spectrum : copy.plotSpectrum;
	const axes = formatLocalizedTemplate(copy.spectrumAxes, {
		lowHz: Math.round(spectrumFrequencyAt(view.frequency[0], binCount, binHz)),
		highHz: binCount > 1 ? Math.round(spectrumFrequencyAt(view.frequency[1], binCount, binHz)) : 0,
		lowDb: Math.round(-120 * view.level[1]), highDb: Math.round(-120 * view.level[0]),
	});

	useEffect(() => {
		const element = surface.current;
		if (!element) return;
		const onWheel = (event: WheelEvent) => {
			if (!event.deltaY) return;
			event.preventDefault();
			const rect = element.getBoundingClientRect();
			const dimension = event.altKey || axis === 'level' ? 'level' : 'frequency';
			const fraction = dimension === 'level' ? (event.clientY - rect.top) / rect.height : (event.clientX - rect.left) / rect.width;
			const factor = event.deltaY < 0 ? 1.25 : 0.8;
			setView(current => zoomSpectrumView(current, dimension, factor, fraction));
		};
		element.addEventListener('wheel', onWheel, { passive: false });
		return () => element.removeEventListener('wheel', onWheel);
	}, [axis, setView]);

	useEffect(() => {
		if (!canvas) return;
		const frame = requestAnimationFrame(() => {
			const node = canvasRef.current;
			const context = node?.getContext('2d');
			if (!node || !context) return;
			context.fillStyle = '#11141a'; context.fillRect(0, 0, node.width, node.height);
			const style = getComputedStyle(node);
			for (const plot of plots) {
				context.strokeStyle = (plot.colorToken && style.getPropertyValue(plot.colorToken).trim()) || '#66d3c5';
				context.lineWidth = 1.5; context.beginPath();
				plot.points.forEach((value, column) => {
					const x = column * COLUMN / WIDTH * node.width;
					const y = value / HEIGHT * node.height;
					if (column) context.lineTo(x, y);
					else context.moveTo(x, y);
				});
				context.stroke();
			}
		});
		return () => cancelAnimationFrame(frame);
	}, [canvas, plots]);

	const move = (event: PointerEvent<HTMLDivElement>) => {
		const rect = event.currentTarget.getBoundingClientRect();
		const active = drag.current;
		if (active?.id === event.pointerId) {
			const x = (event.clientX - active.x) / rect.width;
			const y = (event.clientY - active.y) / rect.height;
			drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
			setView(current => panSpectrumView(current, x, y));
		} else setPointer((event.clientX - rect.left) / rect.width);
	};
	const endDrag = (event: PointerEvent<HTMLDivElement>) => {
		if (drag.current?.id === event.pointerId) drag.current = null;
	};
	return <div className="audio-editor-spectrum">
		<div className="audio-editor-spectrum__actions">
			<button type="button" aria-pressed={axis === 'frequency'} onClick={() => setAxis(axis === 'frequency' ? 'both' : 'frequency')}>{copy.spectrumZoomFrequency}</button>
			<button type="button" aria-pressed={axis === 'level'} onClick={() => setAxis(axis === 'level' ? 'both' : 'level')}>{copy.spectrumZoomLevel}</button>
			<button type="button" aria-label={copy.spectrumZoomIn} onClick={() => setView(current => zoomSpectrumView(current, axis, 2))}>+</button>
			<button type="button" aria-label={copy.spectrumZoomOut} onClick={() => setView(current => zoomSpectrumView(current, axis, 0.5))}>−</button>
			<button type="button" onClick={() => setView(DEFAULT_SPECTRUM_VIEW)}>{copy.spectrumResetView}</button>
		</div>
		<div ref={surface} className="audio-editor-spectrum__surface" role="group" tabIndex={0} aria-label={`${chartLabel ?? ''} · ${axes}`}
			onPointerMove={move} onPointerLeave={() => setPointer(null)}
			onPointerDown={event => {
				if (event.button !== 0 || drag.current) return;
				event.currentTarget.setPointerCapture(event.pointerId);
				drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
				setPointer(null);
			}}
			onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}
			onKeyDown={event => {
				if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
				const x = event.key === 'ArrowLeft' ? 0.1 : event.key === 'ArrowRight' ? -0.1 : 0;
				const y = event.key === 'ArrowUp' ? 0.1 : event.key === 'ArrowDown' ? -0.1 : 0;
				if (!x && !y) return;
				event.preventDefault(); event.stopPropagation();
				setView(current => panSpectrumView(current, x, y));
			}}>
			{canvas ? <canvas ref={canvasRef} width={320} height={112} role="img" aria-label={chartLabel}
				data-live-analysis-spectrum={live ? '' : undefined} data-analysis-spectrum />
				: <svg className="audio-editor-analysis-dialog__plot" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" role="img" aria-label={chartLabel} data-analysis-spectrum>
					{plots.map(plot => <polyline key={plot.id} points={spectrumPlotPoints(plot.points)}
						style={spectrumCurveStyle(plot)} data-spectrum-track-id={plot.id}><title>{plot.name}</title></polyline>)}
				</svg>}
			{peak && <span className="audio-editor-spectrum__marker" style={{ left: `${peak.x * 100}%`, top: `${peak.y * 100}%` }} />}
		</div>
		<p className="audio-editor-spectrum__readout"><span>{axes}</span>{peak && <span>{formatLocalizedTemplate(copy.spectrumPeakDetail,
			{ label: copy.spectrumPeak, frequency: peak.frequency.toFixed(1), level: formatDb(peak.db, 'dB') })}</span>}</p>
	</div>;
}

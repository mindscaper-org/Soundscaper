/* SPDX-License-Identifier: AGPL-3.0-only */

import { useMemo, useState } from 'react';
import type { LivePlaybackSpectrumReport, SpectrumPlotReport } from '../../controller/analysis/live-spectrum-session.ts';
import { DEFAULT_SPECTRUM_VIEW } from '../../spectrum-graph-view.ts';
import { formatDb } from './inspector-helpers.ts';
import { formatLocalizedTemplate } from '../localization-template.ts';
import { resolveAudioEditorColor } from '../timeline/TimelineOverlayComponents.jsx';
import { SpectrumGraph, spectrumCurveStyle, type SpectrumGraphCurve } from './SpectrumGraph.tsx';
import '../dialogs/analysis-dialog.css';
import './spectrum-graph.css';

type Copy = Readonly<Record<string, string>>;

export default function SpectrumResult({ report, copy, inspector = false, live = false }: {
	readonly report: SpectrumPlotReport | LivePlaybackSpectrumReport;
	readonly copy: Copy;
	readonly inspector?: boolean;
	readonly live?: boolean;
}) {
	const [view, setView] = useState(DEFAULT_SPECTRUM_VIEW);
	const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
	const [selected, setSelected] = useState<string | null>(null);
	const curves = useMemo((): SpectrumGraphCurve[] => {
		const tracks = report.tracks ?? [];
		const visible = inspector ? [...tracks, report] : tracks.length > 1 ? tracks : [report];
		return visible.map((curve) => {
			return { id: curve.trackId ?? 'master', name: curve.name ?? copy.master!, peak: curve.peak,
				colorToken: curve.color ? `--clip-${resolveAudioEditorColor(curve.color)}-header` : undefined,
				...('levels' in curve
					? { count: curve.levels.length, readDb: (bin: number) => curve.levels[bin]!, columns: curve.columns }
					: { count: curve.bins.length, readDb: (bin: number) => curve.bins[bin]?.db ?? -120 }) };
		});
	}, [copy.master, inspector, report]);
	const visible = curves.filter(curve => !hidden.has(curve.id));
	const target = visible.find(curve => curve.id === selected) ?? visible[0];
	const toggle = (id: string) => setHidden(previous => {
		const next = new Set(previous);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		return next;
	});
	return <section className="audio-editor-analysis-report" data-analysis-report="spectrum">
		<h4>{copy.plotSpectrum}</h4>
		<SpectrumGraph curves={visible} target={target} binHz={report.sampleRate / report.size}
			copy={copy} view={view} setView={setView} canvas={inspector} live={live} />
		{curves.length > 1 ? <ul className="audio-editor-analysis-dialog__legend">{curves.map(curve =>
			<li key={curve.id} style={spectrumCurveStyle(curve)}>
				<button type="button" className="audio-editor-spectrum__curve" disabled={hidden.has(curve.id)}
					aria-pressed={curve.id === target?.id} onClick={() => setSelected(curve.id)}>{curve.name}</button>
				{' · '}{peakDescription(curve.peak, copy)}{' '}
				<button type="button" aria-pressed={!hidden.has(curve.id)} onClick={() => toggle(curve.id)}>
					{formatLocalizedTemplate(copy.spectrumCurveVisibility, { name: curve.name })}
				</button>
			</li>)}</ul> : <p><strong>{peakDescription(report.peak, copy)}</strong></p>}
		<p>{formatLocalizedTemplate(copy.spectrumConfiguration, { size: report.size, sampleRate: report.sampleRate })}</p>
	</section>;
}

function peakDescription(peak: SpectrumGraphCurve['peak'], copy: Copy): string {
	return peak ? formatLocalizedTemplate(copy.spectrumPeakDetail, {
		label: copy.spectrumPeak, frequency: peak.frequency.toFixed(1), level: formatDb(peak.db, 'dB'),
	}) : copy.spectrumNoPeak!;
}

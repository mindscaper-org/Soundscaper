/* SPDX-License-Identifier: AGPL-3.0-only */

import { EditorButton, EditorInput } from '../EditorNativeControls.tsx';
import { useRef, useState, type CSSProperties } from 'react';
import type { MotionLayer } from '../../motion-composition.ts';

export default function MotionTimelineLayerRow({ layer, durationFrames, checked, busy, copy, onSelect, onMove }: Readonly<{
	layer: MotionLayer; durationFrames: number; checked: boolean; busy: boolean; copy: Readonly<Record<string, string>>;
	onSelect: (checked: boolean) => void; onMove: (deltaFrames: number) => void;
}>) {
	const drag = useRef<{ pointerId: number; start: number; width: number; delta: number } | null>(null); const [offset, setOffset] = useState(0);
	const first = Math.max(0, layer.inFrame.num / layer.inFrame.den); const end = Math.min(durationFrames, layer.outFrame.num / layer.outFrame.den);
	const finish = (pointerId: number, commit: boolean) => {
		const active = drag.current;
		if (active?.pointerId !== pointerId) return;
		drag.current = null; setOffset(0);
		if (commit && active.delta !== 0) onMove(active.delta);
	};
	return <li className="motionscaper-timeline-row" data-motion-layer-row={layer.id} data-motion-in={`${layer.inFrame.num}/${layer.inFrame.den}`}>
		<label><EditorInput type="checkbox" checked={checked} disabled={busy} onChange={(event) => onSelect(event.currentTarget.checked)} />{layer.name}</label>
		<span>{copy[`motionscaperKind_${layer.kind}`]}</span>
		<div className="motionscaper-timeline-track" style={{
			'--motion-layer-start': `${Math.min(100, first / durationFrames * 100)}%`,
			'--motion-layer-width': `${Math.max(0, end - first) / durationFrames * 100}%`,
			'--motion-layer-offset': `${offset}px`,
		} as CSSProperties}>
			<EditorButton type="button" className="motionscaper-timeline-bar" disabled={busy} aria-label={`${layer.name} ${copy.motionscaperTiming}`}
				onKeyDown={(event) => {
					const active = drag.current;
					if (event.key === 'Escape' && active) {
						finish(active.pointerId, false);
						if (event.currentTarget.hasPointerCapture(active.pointerId)) event.currentTarget.releasePointerCapture(active.pointerId);
						event.preventDefault(); event.stopPropagation();
						return;
					}
					if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !event.altKey && !event.ctrlKey && !event.metaKey) {
						event.preventDefault(); onMove((event.key === 'ArrowRight' ? 1 : -1) * (event.shiftKey ? 10 : 1));
					}
				}}
				onPointerDown={(event) => {
					if (event.button !== 0 || drag.current) return;
					drag.current = { pointerId: event.pointerId, start: event.clientX, width: event.currentTarget.parentElement!.getBoundingClientRect().width, delta: 0 };
					event.currentTarget.setPointerCapture(event.pointerId);
				}}
				onPointerMove={(event) => {
					const active = drag.current;
					if (active?.pointerId !== event.pointerId) return;
					const delta = Math.round((event.clientX - active.start) / active.width * durationFrames);
					active.delta = delta; setOffset(delta / durationFrames * active.width);
				}}
				onPointerUp={event => finish(event.pointerId, true)} onPointerCancel={event => finish(event.pointerId, false)} onLostPointerCapture={event => finish(event.pointerId, false)}>
				{layer.inFrame.num / layer.inFrame.den}–{layer.outFrame.num / layer.outFrame.den}
			</EditorButton>
		</div>
	</li>;
}

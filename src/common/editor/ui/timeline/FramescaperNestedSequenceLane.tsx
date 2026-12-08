/* SPDX-License-Identifier: AGPL-3.0-only */

import React, { useState } from 'react';
import { sequenceFrameBoundarySample } from '../../sequence-frame-navigation.ts';
import { formatLocalizedTemplate } from '../localization-template.ts';
import type { NestedSequenceOptions } from '../framescaper-nested-sequence-menu.ts';
import { timelineContentLeft } from './timeline-scroll-space.ts';

const ROW_HEIGHT = 28;

export function layoutPrimaryNestedSequenceLane(options: NestedSequenceOptions | null) {
	if (!options) return null;
	const { occurrences, primary, sampleRate } = options;
	const programme = occurrences.filter(({ parent }) => parent.id === primary.id).sort((a, b) => a.start - b.start);
	if (programme.length === 0) return null;
	const rowEnds: number[] = [];
	let endSample = 0;
	const items = programme.flatMap((occurrence) => {
		const end = occurrence.start + occurrence.length;
		let startSample;
		let endOnTimeline;
		try {
			startSample = sequenceFrameBoundarySample(occurrence.start, primary.rate, sampleRate);
			endOnTimeline = sequenceFrameBoundarySample(end, primary.rate, sampleRate);
		} catch (error: unknown) {
			// Empty placements can outlast the sample clock and still be edited in the menu.
			if (error instanceof RangeError) return [];
			throw error;
		}
		const freeRow = rowEnds.findIndex((rowEnd) => rowEnd <= occurrence.start);
		const row = freeRow < 0 ? rowEnds.length : freeRow;
		rowEnds[row] = end;
		endSample = Math.max(endSample, endOnTimeline);
		return [{ occurrence, row, endSample: endOnTimeline, startSample }];
	});
	return items.length > 0 ? { endSample, items, rows: rowEnds.length } : null;
}

interface LaneProps {
	readonly layout: NonNullable<ReturnType<typeof layoutPrimaryNestedSequenceLane>>;
	readonly copy: Readonly<Record<'nestedSequences' | 'nestedSequenceOccurrenceLabel', string>>;
	readonly panelWidth: number;
	readonly samplesPerPixel: number;
	readonly scrollX: number;
	readonly viewportWidth: number;
	onSeek(sample: number): void;
}

export default function FramescaperNestedSequenceLane({
	layout, copy, panelWidth, samplesPerPixel, scrollX, viewportWidth, onSeek,
}: LaneProps) {
	const [selectedId, setSelectedId] = useState('');
	return <div className="audio-editor-nested-sequence-lane" role="group" aria-label={copy.nestedSequences}
		style={{ height: layout.rows * ROW_HEIGHT }}>
		<div className="audio-editor-nested-sequence-lane__name" style={{ width: panelWidth }}>{copy.nestedSequences}</div>
		<div className="audio-editor-nested-sequence-lane__content" style={{ left: panelWidth }}>
			{layout.items.map(({ occurrence, row, startSample, endSample }) => {
				const left = Math.max(startSample / samplesPerPixel, scrollX - viewportWidth);
				const right = Math.min(endSample / samplesPerPixel, scrollX + 2 * viewportWidth);
				if (right < left) return null;
				const { id, source, parent, start, length } = occurrence;
				const label = formatLocalizedTemplate(copy.nestedSequenceOccurrenceLabel, {
					source: source.name, parent: parent.name, start, end: start + length - 1,
				});
				return <button key={id} type="button" className="audio-editor-nested-sequence-lane__placement"
					data-nested-placement-id={id} aria-label={label} aria-pressed={selectedId === id}
					title={label}
					style={{ left: timelineContentLeft(left), top: row * ROW_HEIGHT, width: Math.max(4, right - left) }}
					onClick={() => { setSelectedId(id); onSeek(startSample); }}>
					{source.name}
				</button>;
			})}
		</div>
	</div>;
}

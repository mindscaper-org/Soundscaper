/* SPDX-License-Identifier: AGPL-3.0-only */

import type { MotionVector2 } from '../../motion-property.ts';
import type { MotionSpatialProperty } from '../../motion-spatial-edit.ts';
import { compareRationals, type Rational } from '../../timeline-time.ts';
import { graphFrame, graphNumber } from './motion-graph-geometry.ts';

const positionId = ({ num, den }: Rational): string => `${num}/${den}`;
const SAMPLE_INTERVALS = 160;

export function motionPositionTrace(curves: MotionSpatialProperty['curves'], anchors: readonly Rational[], duration: number,
	at: (position: Rational) => MotionVector2): string {
	const end = Math.max(duration, ...anchors.map(graphNumber)), interval = end / SAMPLE_INTERVALS;
	const samples = new Map(Array.from({ length: SAMPLE_INTERVALS + 1 }, (_, index) => {
		const frame = graphFrame(end * index / SAMPLE_INTERVALS);
		return [positionId(frame), frame] as const;
	}));
	for (const [index, frame] of anchors.entries()) {
		samples.set(positionId(frame), frame);
		const next = anchors[index + 1];
		if (!next) continue;
		const from = graphNumber(frame), length = graphNumber(next) - from;
		if (length > interval) continue;
		for (const fraction of [0.25, 0.5, 0.75]) {
			const sample = graphFrame(from + fraction * length);
			if (compareRationals(frame, sample) < 0 && compareRationals(sample, next) < 0) samples.set(positionId(sample), sample);
		}
	}
	const holds = new Map<string, Partial<Record<0 | 1, number>>>();
	for (const axis of [0, 1] as const) {
		const curve = curves[axis];
		curve?.segments.forEach((segment, index) => {
			if (segment.kind !== 'hold') return;
			const start = curve.anchors[index]!, finish = curve.anchors[index + 1]!;
			if (start.value === finish.value) return;
			const key = positionId(finish.position);
			holds.set(key, { ...holds.get(key), [axis]: start.value });
		});
	}
	return [...samples.values()].sort(compareRationals).map((position, index) => {
		const current = at(position);
		const left = holds.get(positionId(position));
		if (left && index > 0) return `L${left[0] ?? current[0]},${left[1] ?? current[1]}M${current.join(',')}`;
		return `${index === 0 ? 'M' : 'L'}${current.join(',')}`;
	}).join('');
}

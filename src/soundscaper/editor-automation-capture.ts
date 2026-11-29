/* SPDX-License-Identifier: AGPL-3.0-only */

import { AUTOMATION_LANE_MAXIMUM_CAPTURE_POINTS_V21, type AutomationLanePositionV21, type AutomationLaneV21 } from '../common/editor/automation-lane-v21.ts';
import type { AutomationWriteCaptureSampleV21 } from '../common/editor/automation-write-mode-v21.ts';
import { sampleFrameToBeat } from '../common/editor/timeline-tempo-inverse.ts';
import { compareRationals, type HoldTempoMap } from '../common/editor/timeline-time.ts';
import type { SoundscaperAutomationAuthority } from './editor-automation-session-types.ts';

export function appendOrReplace(
	samples: AutomationWriteCaptureSampleV21[],
	sample: AutomationWriteCaptureSampleV21,
): void {
	const previous = samples.at(-1);
	if (previous) {
		const order = compareRationals(previous.position, sample.position);
		if (order > 0) {
			throw new RangeError(
				'Automation capture is non-monotonic after a backward seek or loop boundary.',
			);
		}
		if (order === 0) {
			samples[samples.length - 1] = sample;
			return;
		}
	}
	if (samples.length >= AUTOMATION_LANE_MAXIMUM_CAPTURE_POINTS_V21) {
		throw new RangeError('Automation gesture capture exceeded its bounded session-memory limit.');
	}
	samples.push(sample);
}

export function lanePosition(
	lane: AutomationLaneV21,
	frame: number,
	current: SoundscaperAutomationAuthority,
): AutomationLanePositionV21 {
	return lane.timebase === 'absolute-samples'
		? frame
		: sampleFrameToBeat(frame, requiredTempoMap(current), current.sampleRate);
}

export function requiredTempoMap(current: SoundscaperAutomationAuthority): HoldTempoMap {
	if (!current.tempoMap) throw new TypeError('Musical automation capture requires the authoritative tempo map.');
	return current.tempoMap;
}

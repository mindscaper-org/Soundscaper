/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	AUTOMATION_LANE_MAXIMUM_CAPTURE_POINTS_V21,
	createAutomationLaneFrameEvaluatorV21,
	type AutomationLanePositionV21,
	type AutomationLaneV21,
} from '../common/editor/automation-lane-v21.ts';
import type { AutomationWriteCaptureSampleV21 } from '../common/editor/automation-write-mode-v21.ts';
import { createSampleFrameBeatProjector } from '../common/editor/timeline-tempo-inverse.ts';
import { compareRationals } from '../common/editor/timeline-time.ts';
import type { SoundscaperAutomationAuthority } from './editor-automation-session-types.ts';

export function createAutomationCaptureFrames(
	lane: AutomationLaneV21,
	{ sampleRate, tempoMap }: SoundscaperAutomationAuthority,
) {
	let position: (frame: number) => AutomationLanePositionV21 = frame => frame;
	if (lane.timebase === 'musical-beats') {
		if (!tempoMap) throw new TypeError('Musical automation capture requires the authoritative tempo map.');
		position = createSampleFrameBeatProjector(tempoMap, sampleRate);
	}
	const options = { sampleRate, tempoMap };
	return { options, position, evaluate: createAutomationLaneFrameEvaluatorV21(lane, options) };
}

export function appendAutomationCaptureSample(
	samples: AutomationWriteCaptureSampleV21[],
	sample: AutomationWriteCaptureSampleV21,
): void {
	const previous = samples.at(-1);
	if (previous) {
		const order = compareRationals(previous.position, sample.position);
		if (order > 0) {
			throw new RangeError('Automation capture is non-monotonic after a backward seek or loop boundary.');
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

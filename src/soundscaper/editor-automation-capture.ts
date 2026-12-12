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
import type { SoundscaperAutomationAuthority, SoundscaperAutomationGestureToken } from './editor-automation-session-types.ts';

type GestureIdentity = Pick<SoundscaperAutomationGestureToken, 'laneId' | 'generation'>;

export function createAutomationGestureToken(identity: GestureIdentity): SoundscaperAutomationGestureToken {
	return Object.freeze({
		type: 'soundscaper-automation-gesture-v21',
		laneId: identity.laneId,
		generation: identity.generation,
	});
}

export function matchesAutomationGestureToken(value: SoundscaperAutomationGestureToken, identity: GestureIdentity): boolean {
	return value?.type === 'soundscaper-automation-gesture-v21'
		&& value.laneId === identity.laneId && value.generation === identity.generation;
}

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

export function compareAutomationCapturePositions(left: AutomationLanePositionV21, right: AutomationLanePositionV21): -1 | 0 | 1 {
	if (typeof left === 'number' && typeof right === 'number' && Number.isSafeInteger(left) && Number.isSafeInteger(right)) {
		return left < right ? -1 : left > right ? 1 : 0;
	}
	return compareRationals(left, right);
}

export function appendAutomationCaptureSample(
	samples: AutomationWriteCaptureSampleV21[],
	sample: AutomationWriteCaptureSampleV21,
): void {
	const previous = samples.at(-1);
	if (previous) {
		const order = compareAutomationCapturePositions(previous.position, sample.position);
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

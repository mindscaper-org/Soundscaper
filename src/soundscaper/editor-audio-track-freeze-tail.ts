/* SPDX-License-Identifier: AGPL-3.0-only */
import { rackTailFrames } from '../common/editor/effects.js';
import { createFreezeRackAutomationSelector } from './editor-audio-track-freeze-automation.ts';
import { dataArray, nonNegativeInteger, positiveInteger, safeAdd, stableId } from './editor-audio-track-freeze-values.ts';

/** Capture clip and track inserts in series, within the existing ten-second freeze tail budget. */
export function soundscaperFreezeTailFrames(track: Readonly<Record<string, unknown>>, clips: readonly Readonly<Record<string, unknown>>[],
	sampleRate: number, automationLanes: unknown, laneEndFrame: number): number {
	const maximumTailSeconds = 10;
	const maximumTailFrames = sampleRate * maximumTailSeconds;
	const lanes = dataArray(automationLanes, 'freeze automation lanes');
	const clipAutomation: readonly unknown[] = [];
	const tail = (owner: Readonly<Record<string, unknown>>, rackAutomation: readonly unknown[]): number =>
		owner.effectsActive === false ? 0 : rackTailFrames(owner.effects ?? [], sampleRate, maximumTailSeconds, rackAutomation);
	let clipTail = 0;
	for (const clip of clips) {
		const clipEnd = safeAdd(nonNegativeInteger(clip.timelineStartFrame, 'clip start'),
			positiveInteger(clip.durationFrames, 'clip duration'), 'clip range');
		const gap = laneEndFrame - clipEnd;
		if (gap >= maximumTailFrames) continue;
		clipTail = Math.max(clipTail, tail(clip, clipAutomation) - gap);
	}
	const trackAutomation = createFreezeRackAutomationSelector(lanes)(stableId(track.id, 'freeze tail track'));
	return Math.min(maximumTailFrames, clipTail + tail(track, trackAutomation));
}

/* SPDX-License-Identifier: AGPL-3.0-only */
import { rackTailFrames } from '../common/editor/effects.js';
import { dataArray, nonNegativeInteger, positiveInteger, safeAdd } from './editor-audio-track-freeze-values.ts';

/** Capture clip and track inserts in series, within the existing ten-second freeze tail budget. */
export function soundscaperFreezeTailFrames(track: Readonly<Record<string, unknown>>, clips: readonly Readonly<Record<string, unknown>>[],
	sampleRate: number, automationLanes: unknown, laneEndFrame: number): number {
	const lanes = dataArray(automationLanes, 'freeze automation lanes');
	const tail = (owner: Readonly<Record<string, unknown>>): number => owner.effectsActive === false ? 0
		: rackTailFrames(owner.effects ?? [], sampleRate, 10, lanes);
	let clipTail = 0;
	for (const clip of clips) {
		const clipEnd = safeAdd(nonNegativeInteger(clip.timelineStartFrame, 'clip start'),
			positiveInteger(clip.durationFrames, 'clip duration'), 'clip range');
		clipTail = Math.max(clipTail, tail(clip) - (laneEndFrame - clipEnd));
	}
	return Math.min(sampleRate * 10, clipTail + tail(track));
}

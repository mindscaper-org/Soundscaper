/* SPDX-License-Identifier: AGPL-3.0-only */
import { rackTailFrames } from '../common/editor/effects.js';
import { normalizeParameterAddress } from '../common/editor/parameter-address.ts';
import { dataArray, nonNegativeInteger, positiveInteger, safeAdd, stableId } from './editor-audio-track-freeze-values.ts';

/** Capture clip and track inserts in series, within the existing ten-second freeze tail budget. */
export function soundscaperFreezeTailFrames(track: Readonly<Record<string, unknown>>, clips: readonly Readonly<Record<string, unknown>>[],
	sampleRate: number, automationLanes: unknown, laneEndFrame: number): number {
	const maximumTailSeconds = 10;
	const maximumTailFrames = sampleRate * maximumTailSeconds;
	const lanes = dataArray(automationLanes, 'freeze automation lanes');
	const noAutomation: readonly unknown[] = [];
	const tail = (owner: Readonly<Record<string, unknown>>, loadAutomation?: () => readonly unknown[]): number => {
		if (owner.effectsActive === false) return 0;
		const effects = owner.effects;
		if (effects == null || (Array.isArray(effects) && effects.length === 0)) return 0;
		const automation = loadAutomation && (!Array.isArray(effects)
			|| effects.some((effect: Readonly<{ enabled?: unknown }> | null) => effect?.enabled !== false))
			? loadAutomation() : noAutomation;
		return rackTailFrames(effects, sampleRate, maximumTailSeconds, automation);
	};
	let clipTail = 0;
	for (const clip of clips) {
		const clipEnd = safeAdd(nonNegativeInteger(clip.timelineStartFrame, 'clip start'),
			positiveInteger(clip.durationFrames, 'clip duration'), 'clip range');
		const gap = laneEndFrame - clipEnd;
		if (gap >= maximumTailFrames) continue;
		clipTail = Math.max(clipTail, tail(clip) - gap);
	}
	const trackId = stableId(track.id, 'freeze tail track');
	const trackTail = tail(track, () => lanes.filter(lane => {
		const address = normalizeParameterAddress(lane.address);
		return address.kind === 'effect' && address.strip.kind === 'track' && address.strip.id === trackId;
	}));
	return Math.min(maximumTailFrames, clipTail + trackTail);
}

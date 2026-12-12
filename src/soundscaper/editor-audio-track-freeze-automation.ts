/* SPDX-License-Identifier: AGPL-3.0-only */

import { prepareAutomationLaneForSchedulingV21 } from '../common/editor/automation-lane-v21.ts';
import { readClosedDomainArray } from '../common/foundation/closed-domain-value.ts';

// Match the V1 freeze digest's automation collection bound.
const MAXIMUM_FREEZE_LANES = 4_096;
const EMPTY_LANES: readonly unknown[] = Object.freeze([]);

export type FreezeRackAutomationSelector = (trackId: string) => readonly unknown[];

/** Admit the complete lane collection once and group the lanes that can affect a track rack. */
export function createFreezeRackAutomationSelector(automation: readonly unknown[]): FreezeRackAutomationSelector {
	let byTrack: ReadonlyMap<string, readonly unknown[]> | undefined;
	return trackId => (byTrack ??= indexRackAutomation(automation)).get(trackId) ?? EMPTY_LANES;
}

function indexRackAutomation(automation: readonly unknown[]): ReadonlyMap<string, readonly unknown[]> {
	const lanes = readClosedDomainArray(automation, 'audio track freeze automation lanes', 0, MAXIMUM_FREEZE_LANES);
	const byTrack = new Map<string, unknown[]>();
	for (const lane of lanes) {
		const { address } = prepareAutomationLaneForSchedulingV21(lane);
		if (address.kind !== 'effect' || address.strip.kind !== 'track') continue;
		const trackId = address.strip.id;
		const rack = byTrack.get(trackId);
		if (rack) rack.push(lane);
		else byTrack.set(trackId, [lane]);
	}
	return byTrack;
}

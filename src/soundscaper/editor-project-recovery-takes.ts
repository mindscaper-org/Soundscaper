/* SPDX-License-Identifier: AGPL-3.0-only */

/** Omit unreadable takes and remove only the lane and comp references they leave dangling. */
export function repairSoundscaperRecoveryTakeMedia(
	value: unknown, available: ReadonlySet<string>, path: string,
	note: (path: string, reason: string, reasonCode: 'take-media-unavailable') => void,
): unknown[] {
	return values(value).flatMap((value, groupIndex) => {
		const group = record(value);
		if (!group || !Array.isArray(group.takes)) return [value];
		const originalTakes = values(group.takes);
		const removedIds = new Set<string>();
		const removedLanes = new Set<string>();
		const takes = originalTakes.filter((value, index) => {
			const take = record(value);
			if (typeof take?.sourceId !== 'string' || available.has(take.sourceId)) return true;
			if (typeof take.id === 'string') removedIds.add(take.id);
			if (typeof take.laneId === 'string') removedLanes.add(take.laneId);
			note(`${path}[${String(groupIndex)}].takes[${String(index)}]`, 'Removed a take whose media is unavailable.', 'take-media-unavailable');
			return false;
		});
		if (takes.length === originalTakes.length) return [value];
		if (takes.length === 0) return [];
		for (const take of takes) removedLanes.delete(String(record(take)?.laneId));
		return [{ ...group, takes,
			lanes: values(group.lanes).filter(lane => !removedLanes.has(String(record(lane)?.id))),
			laneOrder: values(group.laneOrder).filter(laneId => !removedLanes.has(String(laneId))),
			compRegions: values(group.compRegions).filter(region => !removedIds.has(String(record(region)?.takeId))),
		}];
	});
}

function values(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
function record(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

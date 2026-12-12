/* SPDX-License-Identifier: AGPL-3.0-only */

import { exactRecordIdIndex } from '../common/editor/exact-record-id-index.ts';

type DataRecord = Record<string, unknown>;
type Admission = (path: string, update: (draft: DataRecord) => void, relationships?: boolean, reportFailure?: boolean) => boolean;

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

/** Restore an absent lane order when the saved lanes and takes still agree. */
export function restoreSoundscaperRecoveryTakeGroups(value: unknown, saved: unknown, attempt: Admission,
	note: (path: string, reason: string) => void,
): void {
	const groups = values(value);
	if (groups.length > 1 && attempt('takeGroups', draft => { draft.takeGroups = groups; }, false, false)) return;
	const admitted: number[] = [];
	const missing: { slot: number; group: DataRecord; laneOrder: readonly string[] }[] = [];
	const insert = (slot: number, position: number, group: unknown, report: boolean): boolean => attempt(`takeGroups[${String(slot)}]`, draft => {
		const current = values(draft.takeGroups);
		current.splice(position, 0, group);
		draft.takeGroups = current;
	}, false, report);
	for (const [slot, value] of groups.entries()) {
		const group = record(value);
		if (typeof group?.id === 'string' && !Object.hasOwn(group, 'laneOrder')) {
			const laneOrder = values(group.lanes).map(lane => record(lane)?.id);
			if (laneOrder.length && laneOrder.every((id): id is string => typeof id === 'string')) {
				missing.push({ slot, group, laneOrder });
				continue;
			}
		}
		if (insert(slot, admitted.length, value, true)) admitted.push(slot);
	}
	if (!missing.length) return;
	const byId = exactRecordIdIndex(groups.map(record).filter(group => group !== null));
	const savedSlots = new Map(values(saved).map((group, slot) => [group, slot]));
	let position = 0;
	for (const { slot, group, laneOrder } of missing) {
		// Keep the admitted groups and test the restored row at its original relative position.
		while (position < admitted.length && admitted[position]! < slot) position += 1;
		if (byId.get(group.id) === group && insert(slot, position, { ...group, laneOrder }, false)) {
			admitted.splice(position, 0, slot);
			note(`takeGroups[${String(savedSlots.get(group) ?? slot)}].laneOrder`, 'Rebuilt the missing take lane order from the saved lanes.');
			continue;
		}
		insert(slot, position, group, true);
	}
}

function values(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
function record(value: unknown): DataRecord | null {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as DataRecord : null;
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import { exactRecordIdIndex } from '../common/editor/exact-record-id-index.ts';
import { validateTakeCompDocumentGroupsV17 } from '../common/editor/take-comp-document-v17.ts';
import { TAKE_COMP_MAXIMUM_ENTITIES } from '../common/editor/take-comp-domain.ts';

type DataRecord = Record<string, unknown>;
type Admission = (path: string, update: (draft: DataRecord) => void, relationships?: boolean, reportFailure?: boolean) => boolean;
type CompRegionRepair = Readonly<{ retained: DataRecord; witness: DataRecord; omitted: readonly number[] }>;
type DeferredGroup = Readonly<{ slot: number; group: DataRecord }> &
	(Readonly<{ laneOrder: readonly string[] }> | Readonly<{ regions: CompRegionRepair }>);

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

/** Restore damaged groups after independently valid groups have claimed their exact ownership. */
export function restoreSoundscaperRecoveryTakeGroups(value: unknown, saved: unknown, attempt: Admission,
	note: (path: string, reason: string) => void,
): void {
	const groups = values(value);
	if (groups.length > 1 && attempt('takeGroups', draft => { draft.takeGroups = groups; }, false, false)) return;
	const admitted: number[] = [];
	const pending: DeferredGroup[] = [];
	const insert = (slot: number, position: number, group: unknown, report: boolean, witness?: DataRecord): boolean => attempt(`takeGroups[${String(slot)}]`, draft => {
		const current = values(draft.takeGroups);
		current.splice(position, 0, witness ?? group);
		if (witness) {
			validateTakeCompDocumentGroupsV17(current, draft);
			current[position] = group;
		}
		draft.takeGroups = current;
	}, false, report);
	for (const [slot, value] of groups.entries()) {
		const group = record(value);
		if (typeof group?.id === 'string' && !Object.hasOwn(group, 'laneOrder')) {
			const laneOrder = values(group.lanes).map(lane => record(lane)?.id);
			if (laneOrder.length && laneOrder.every((id): id is string => typeof id === 'string')) {
				pending.push({ slot, group, laneOrder });
				continue;
			}
		}
		const regions = group && repairCompRegionEnds(group);
		if (regions) {
			pending.push({ slot, group, regions });
			continue;
		}
		if (insert(slot, admitted.length, value, true)) admitted.push(slot);
	}
	if (!pending.length) return;
	const byId = exactRecordIdIndex(groups.map(record).filter(group => group !== null));
	const savedGroups = values(saved);
	const savedSlots = new Map(savedGroups.map((group, slot) => [group, slot]));
	const originalById = pending.some(candidate => 'regions' in candidate)
		? exactRecordIdIndex(savedGroups.map(record).filter(group => group !== null)) : null;
	let position = 0;
	for (const candidate of pending) {
		const { slot, group } = candidate;
		// Keep the admitted groups and test the restored row at its original relative position.
		while (position < admitted.length && admitted[position]! < slot) position += 1;
		if (byId.get(group.id) === group) {
			const path = `takeGroups[${String(savedSlots.get(group) ?? slot)}]`;
			if ('laneOrder' in candidate) {
				if (insert(slot, position, { ...group, laneOrder: candidate.laneOrder }, false)) {
					admitted.splice(position, 0, slot);
					note(`${path}.laneOrder`, 'Rebuilt the missing take lane order from the saved lanes.');
					continue;
				}
			} else if (originalById?.get(group.id) === group
				&& insert(slot, position, candidate.regions.retained, false, candidate.regions.witness)) {
				admitted.splice(position, 0, slot);
				for (const index of candidate.regions.omitted) {
					note(`${path}.compRegions[${String(index)}]`, 'Omitted a comp region with an invalid end.');
				}
				continue;
			}
		}
		insert(slot, position, group, true);
	}
}

function repairCompRegionEnds(group: DataRecord): CompRegionRepair | null {
	const regions: readonly unknown[] = values(group.compRegions);
	if (regions.length < 2 || regions.length > TAKE_COMP_MAXIMUM_ENTITIES || !sampleFrame(group.endSample)) return null;
	const takeEnds = new Map<unknown, number>();
	for (const value of values(group.takes)) {
		const take = record(value);
		if (!take || !sampleFrame(take.endSample)) return null;
		takeEnds.set(take.id, take.endSample);
	}
	const retained: DataRecord[] = [];
	const checked: DataRecord[] = [];
	const omitted: number[] = [];
	for (const [slot, value] of regions.entries()) {
		const region = record(value);
		if (!region || !sampleFrame(region.startSample)) return null;
		const takeEnd = takeEnds.get(region.takeId);
		if (takeEnd === undefined) return null;
		const limit = Math.min(takeEnd, group.endSample);
		if (sampleFrame(region.endSample) && region.endSample > region.startSample && region.endSample <= limit) {
			retained.push(region);
			checked.push(region);
			continue;
		}
		if (region.startSample >= limit) return null;
		// Validate every original region identity and start with the smallest possible positive extent.
		checked.push({ ...region, endSample: region.startSample + 1 });
		omitted.push(slot);
	}
	return omitted.length && retained.length ? { retained: { ...group, compRegions: retained },
		witness: { ...group, compRegions: checked }, omitted } : null;
}

function sampleFrame(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function values(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
function record(value: unknown): DataRecord | null {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as DataRecord : null;
}

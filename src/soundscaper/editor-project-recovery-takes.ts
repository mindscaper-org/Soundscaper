/* SPDX-License-Identifier: AGPL-3.0-only */

import { exactRecordIdIndex } from '../common/editor/exact-record-id-index.ts';
import { externalMediaForSource } from '../common/editor/desktop-external-media.ts';
import { createTakeCompDocumentGroupsV17, validateTakeCompDocumentGroupsV17 } from '../common/editor/take-comp-document-v17.ts';
import { TAKE_COMP_MAXIMUM_ENTITIES } from '../common/editor/take-comp-domain.ts';

type DataRecord = Record<string, unknown>;
type Admission = (path: string, update: (draft: DataRecord) => void, relationships?: boolean, reportFailure?: boolean) => boolean;
type GroupOmission = Readonly<{
	retained: DataRecord; witness: DataRecord; omitted: readonly number[]; collection: 'takes' | 'compRegions'; reason: string;
}>;
type MissingTakeLane = Readonly<{ index: number; laneId: string; lane: DataRecord; take: DataRecord }>;
type MissingCompRegionTake = Readonly<{ index: number; region: DataRecord; take: DataRecord }>;
type SavedGroupSlot = Readonly<{ slot: number; value: unknown }>;
type SavedLaneInventory = readonly { readonly id: string }[];
type DeferredGroup = Readonly<{ slot: number; group: DataRecord }> &
	(Readonly<{ laneOrder: readonly string[] }> | Readonly<{ lanes: SavedLaneInventory }>
		| Readonly<{ omission: GroupOmission }> | Readonly<{ sourceStartSlots: readonly number[] }>
		| Readonly<{ takeLane: MissingTakeLane }> | Readonly<{ regionTake: MissingCompRegionTake }> | Readonly<{ reorderTakes: true }>);

/** Omit unreadable takes and remove only the lane and comp references they leave dangling. */
export function repairSoundscaperRecoveryTakeMedia(
	value: unknown, available: Pick<ReadonlySet<string>, 'has'>, path: string,
	note: (path: string, reason: string, reasonCode: 'take-media-unavailable') => void,
	savedSlots?: number[],
): unknown[] {
	const savedGroups = values(value);
	const retained: unknown[] = [];
	let savedIdentities: ReturnType<typeof exactSavedTakeIdentities> | undefined;
	const keep = (group: unknown, slot: number): void => {
		retained.push(group);
		savedSlots?.push(slot);
	};
	savedGroups.forEach((value, groupIndex) => {
		const group = record(value);
		if (!group || !Array.isArray(group.takes)) return keep(value, groupIndex);
		const originalTakes = values(group.takes);
		let selected: ReadonlySet<string> | null | undefined;
		const unavailable = (take: DataRecord | null): boolean => {
			if (!take) return false;
			if (typeof take.sourceId === 'string') return !available.has(take.sourceId);
			// A malformed media reference allows omission only for an unambiguous, unused take.
			if (typeof take.id !== 'string' || !take.id || typeof take.laneId !== 'string' || !take.laneId) return false;
			if (selected === undefined) selected = savedCompTakeIds(group.compRegions);
			if (!selected || selected.has(take.id)) return false;
			const identities = savedIdentities ??= exactSavedTakeIdentities(savedGroups);
			return identities.get(group.id) === group && identities.get(take.id) === take;
		};
		const firstUnavailable = originalTakes.findIndex((value, index) => !(index in originalTakes) || unavailable(record(value)));
		if (firstUnavailable === -1) return keep(value, groupIndex);
		const removedIds = new Set<string>();
		const removedLanes = new Set<string>();
		const takes = originalTakes.filter((value, index) => {
			if (index < firstUnavailable) return true;
			const take = record(value);
			if (!take || !unavailable(take)) return true;
			if (typeof take.id === 'string') removedIds.add(take.id);
			if (typeof take.laneId === 'string') removedLanes.add(take.laneId);
			note(`${path}[${String(groupIndex)}].takes[${String(index)}]`, 'Removed a take whose media is unavailable.', 'take-media-unavailable');
			return false;
		});
		if (takes.length === originalTakes.length) return keep(value, groupIndex);
		if (takes.length === 0) return;
		const savedRegions = values(group.compRegions);
		const compRegions = savedRegions.filter(region => {
			const takeId = record(region)?.takeId;
			return typeof takeId !== 'string' || !removedIds.has(takeId);
		});
		// Rebuilding an absent order must retain the complete authored comp.
		if (!Object.hasOwn(group, 'laneOrder') && compRegions.length !== savedRegions.length) return;
		keep({ ...keepTakeLanes(group, takes, removedLanes), compRegions }, groupIndex);
	});
	return retained;
}

function savedCompTakeIds(value: unknown): ReadonlySet<string> | null {
	if (!Array.isArray(value) || value.length > TAKE_COMP_MAXIMUM_ENTITIES) return null;
	const selected = new Set<string>();
	for (const region of values(value)) {
		const id = record(region)?.takeId;
		if (typeof id !== 'string' || !id) return null;
		selected.add(id);
	}
	return selected;
}

export function inferMissingRecoveryTakeLaneOrder(group: DataRecord): readonly string[] | null {
	if (Object.hasOwn(group, 'laneOrder')) return null;
	const lanes = values(group.lanes);
	if (!lanes.length || lanes.length > TAKE_COMP_MAXIMUM_ENTITIES) return null;
	const order = lanes.map(lane => record(lane)?.id);
	return order.every((id): id is string => typeof id === 'string') ? order : null;
}

export function inferMissingRecoveryTakeLanes(group: DataRecord): SavedLaneInventory | null {
	if (Object.hasOwn(group, 'lanes')) return null;
	const order = values(group.laneOrder);
	if (!order.length || order.length > TAKE_COMP_MAXIMUM_ENTITIES || !order.every((id): id is string => typeof id === 'string')) return null;
	return order.map(id => ({ id }));
}

/** Prove lane ownership against the original groups, including the ones recovery drops. */
export function createRecoveryTakeLaneInventoryProof(value: unknown): (group: DataRecord, lanes: SavedLaneInventory) => boolean {
	const saved = values(value);
	const identities = exactSavedTakeIdentities(saved);
	const owners = exactSavedLaneOrderOwners(saved);
	return (group, lanes) => identities.get(group.id) === group
		&& lanes.every(({ id }) => owners.get(id) === group && !identities.has(id));
}

/** Restore damaged groups after independently valid groups have claimed their exact ownership. */
export function restoreSoundscaperRecoveryTakeGroups(value: unknown, saved: unknown, savedSlots: readonly number[], attempt: Admission,
	note: (path: string, reason: string) => void,
): void {
	const groups = values(value);
	if (groups.length > 1 && attempt('takeGroups', draft => { draft.takeGroups = groups; }, false, false)) return;
	const admitted: number[] = [];
	const ordinary: SavedGroupSlot[] = [];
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
	for (const [index, value] of groups.entries()) {
		const slot = savedSlots[index]!;
		const group = record(value);
		if (typeof group?.id === 'string') {
			const laneOrder = inferMissingRecoveryTakeLaneOrder(group);
			if (laneOrder) {
				pending.push({ slot, group, laneOrder });
				continue;
			}
		}
		if (typeof group?.id === 'string') {
			const lanes = inferMissingRecoveryTakeLanes(group);
			if (lanes) {
				pending.push({ slot, group, lanes });
				continue;
			}
		}
		const omission = group && (repairCompRegionEnds(group) ?? repairUnusedTakeOffsets(group));
		if (omission) {
			pending.push({ slot, group, omission });
			continue;
		}
		const takes = values(group?.takes);
		let sourceStartSlots: number[] | undefined;
		if (takes.length <= TAKE_COMP_MAXIMUM_ENTITIES) {
			for (const [index, value] of takes.entries()) {
				const take = record(value);
				if (take && !Object.hasOwn(take, 'sourceStartSample')) (sourceStartSlots ??= []).push(index);
			}
		}
		if (group && sourceStartSlots) {
			pending.push({ slot, group, sourceStartSlots });
			continue;
		}
		const takeLane = group && missingSingleLaneTake(group);
		if (group && takeLane) {
			pending.push({ slot, group, takeLane });
			continue;
		}
		const regionTake = group && missingCompRegionTake(group);
		if (group && regionTake) {
			pending.push({ slot, group, regionTake });
			continue;
		}
		if (typeof group?.id === 'string' && takeRowsOutOfOrder(group)) {
			pending.push({ slot, group, reorderTakes: true });
			continue;
		}
		ordinary.push({ slot, value });
	}
	restoreOrdinary(ordinary, ordinary.length !== groups.length);
	if (!pending.length) return;
	const byId = exactRecordIdIndex(groups.map(record).filter(group => group !== null));
	const savedGroups = values(saved);
	const originalById = pending.some(candidate => !('laneOrder' in candidate) && !('lanes' in candidate))
		? exactRecordIdIndex(savedGroups.map(record).filter(group => group !== null)) : null;
	let savedIdentities: ReturnType<typeof exactSavedTakeIdentities> | undefined;
	let proveLaneInventory: ReturnType<typeof createRecoveryTakeLaneInventoryProof> | undefined;
	let position = 0;
	for (const candidate of pending) {
		const { slot, group } = candidate;
		// Keep the admitted groups and test the restored row at its original relative position.
		while (position < admitted.length && admitted[position]! < slot) position += 1;
		if (byId.get(group.id) === group) {
			const path = `takeGroups[${String(slot)}]`;
			if ('laneOrder' in candidate) {
				if (insert(slot, position, { ...group, laneOrder: candidate.laneOrder }, false)) {
					admitted.splice(position, 0, slot);
					note(`${path}.laneOrder`, 'Rebuilt the missing take lane order from the saved lanes.');
					continue;
				}
			} else if ('lanes' in candidate) {
				proveLaneInventory ??= createRecoveryTakeLaneInventoryProof(savedGroups);
				if (proveLaneInventory(group, candidate.lanes)
					&& insert(slot, position, { ...group, lanes: candidate.lanes }, false)) {
					admitted.splice(position, 0, slot);
					note(`${path}.lanes`, 'Rebuilt the missing take lanes from the saved lane order.');
					continue;
				}
			} else if ('sourceStartSlots' in candidate) {
				const { sourceStartSlots } = candidate;
				if (originalById?.get(group.id) === group && attempt(path, draft => {
					const current = values(draft.takeGroups);
					current.splice(position, 0, restoreWholeSourceTakeStarts(group, sourceStartSlots, draft.sources));
					draft.takeGroups = current;
				}, false, false)) {
					admitted.splice(position, 0, slot);
					for (const index of sourceStartSlots) {
						note(`${path}.takes[${String(index)}].sourceStartSample`, 'Restored the missing start of a take that spans its verified audio source.');
					}
					continue;
				}
			} else if ('takeLane' in candidate) {
				const { index, laneId, lane, take } = candidate.takeLane;
				if (originalById?.get(group.id) === group
					&& (savedIdentities ??= exactSavedTakeIdentities(savedGroups)).get(laneId) === lane
					&& savedIdentities.get(take.id) === take && attempt(path, draft => {
						if (!isVerifiedTakeSource(findTakeSource(take.sourceId, draft.sources))) {
							throw new RangeError('The take has no verified audio source.');
						}
						const takes = values(group.takes).slice();
						takes[index] = { ...take, laneId };
						const current = values(draft.takeGroups);
						current.splice(position, 0, { ...group, takes });
						draft.takeGroups = current;
					}, false, false)) {
					admitted.splice(position, 0, slot);
					note(`${path}.takes[${String(index)}].laneId`, 'Restored the missing take lane from its sole saved lane.');
					continue;
				}
			} else if ('regionTake' in candidate) {
				const { index, region, take } = candidate.regionTake;
				// Prove uniqueness against the full saved group, including any subsequently unavailable take.
				if (originalById?.get(group.id) === group
					&& (savedIdentities ??= exactSavedTakeIdentities(savedGroups)).get(region.id) === region
					&& savedIdentities.get(take.id) === take && attempt(path, draft => {
						if (!isVerifiedTakeSource(findTakeSource(take.sourceId, draft.sources))) {
							throw new RangeError('The comp region has no verified audio source.');
						}
						const compRegions = values(group.compRegions).slice();
						compRegions[index] = { ...region, takeId: take.id };
						const current = values(draft.takeGroups);
						current.splice(position, 0, { ...group, compRegions });
						draft.takeGroups = current;
					}, false, false)) {
					admitted.splice(position, 0, slot);
					note(`${path}.compRegions[${String(index)}].takeId`, 'Restored the missing comp take from the only saved take covering the region.');
					continue;
				}
			} else if ('reorderTakes' in candidate) {
				if (originalById?.get(group.id) === group && attempt(path, draft => {
					const [canonical] = createTakeCompDocumentGroupsV17([group], draft);
					const savedTakes = exactRecordIdIndex(values(group.takes).map(record).filter(take => take !== null));
					const takes = canonical!.takes.map(({ id }) => savedTakes.get(id));
					const current = values(draft.takeGroups);
					current.splice(position, 0, { ...group, takes });
					draft.takeGroups = current;
				}, false, false)) {
					admitted.splice(position, 0, slot);
					note(`${path}.takes`, 'Restored the saved take rows to their canonical order.');
					continue;
				}
			} else if (originalById?.get(group.id) === group
				&& insert(slot, position, candidate.omission.retained, false, candidate.omission.witness)) {
				admitted.splice(position, 0, slot);
				const { collection, omitted, reason } = candidate.omission;
				for (const index of omitted) {
					note(`${path}.${collection}[${String(index)}]`, reason);
				}
				continue;
			}
		}
		insert(slot, position, group, true);
	}

	function restoreOrdinary(range: readonly SavedGroupSlot[], tryBatch = true): void {
		if (range.length <= 8) {
			for (const { slot, value } of range) if (insert(slot, admitted.length, value, true)) admitted.push(slot);
			return;
		}
		if (tryBatch && attempt('takeGroups', draft => {
			draft.takeGroups = [...values(draft.takeGroups), ...range.map(({ value }) => value)];
		}, false, false)) {
			for (const { slot } of range) admitted.push(slot);
			return;
		}
		// Admit the earlier prefix first so conflicting later records cannot displace it.
		const middle = Math.floor(range.length / 2);
		restoreOrdinary(range.slice(0, middle));
		restoreOrdinary(range.slice(middle));
	}
}

function takeRowsOutOfOrder(group: DataRecord): boolean {
	const takes = values(group.takes);
	const laneOrder = values(group.laneOrder);
	if (takes.length < 2 || takes.length > TAKE_COMP_MAXIMUM_ENTITIES
		|| !laneOrder.length || laneOrder.length > TAKE_COMP_MAXIMUM_ENTITIES) return false;
	const ranks = new Map(laneOrder.map((id, index) => [id, index]));
	let previousRank = -1;
	let previousId = '';
	for (const value of takes) {
		const take = record(value);
		const rank = ranks.get(take?.laneId);
		if (rank === undefined || typeof take?.id !== 'string') return false;
		if (rank < previousRank || (rank === previousRank && take.id < previousId)) return true;
		previousRank = rank;
		previousId = take.id;
	}
	return false;
}

function missingSingleLaneTake(group: DataRecord): MissingTakeLane | null {
	const lanes = values(group.lanes);
	const lane = record(lanes[0]);
	const laneOrder = values(group.laneOrder);
	const takes = values(group.takes);
	if (lanes.length !== 1 || typeof lane?.id !== 'string' || laneOrder.length !== 1 || laneOrder[0] !== lane.id
		|| takes.length > TAKE_COMP_MAXIMUM_ENTITIES) return null;
	const index = takes.findIndex(value => {
		const take = record(value);
		return take !== null && !Object.hasOwn(take, 'laneId');
	});
	const take = record(takes[index]);
	return typeof take?.id === 'string' ? { index, laneId: lane.id, lane, take } : null;
}

function missingCompRegionTake(group: DataRecord): MissingCompRegionTake | null {
	const regions = values(group.compRegions);
	const takes = values(group.takes);
	if (regions.length > TAKE_COMP_MAXIMUM_ENTITIES || takes.length > TAKE_COMP_MAXIMUM_ENTITIES) return null;
	const index = regions.findIndex(value => {
		const region = record(value);
		return region !== null && !Object.hasOwn(region, 'takeId');
	});
	const region = record(regions[index]);
	if (typeof region?.id !== 'string' || !sampleFrame(region.startSample)
		|| !sampleFrame(region.endSample) || region.endSample <= region.startSample) return null;
	let coveringTake: DataRecord | null = null;
	for (const value of takes) {
		const take = record(value);
		if (typeof take?.id !== 'string' || !sampleFrame(take.startSample)
			|| !sampleFrame(take.endSample) || take.endSample <= take.startSample) return null;
		if (take.startSample > region.startSample || take.endSample < region.endSample) continue;
		if (coveringTake) return null;
		coveringTake = take;
	}
	return coveringTake ? { index, region, take: coveringTake } : null;
}

/** An omitted group still contributes every identity claimed by its original records. */
function exactSavedTakeIdentities(saved: readonly unknown[]): ReadonlyMap<unknown, DataRecord | null> {
	if (saved.length > TAKE_COMP_MAXIMUM_ENTITIES) return new Map();
	const identities: DataRecord[] = [];
	let remaining = TAKE_COMP_MAXIMUM_ENTITIES - saved.length;
	for (const value of saved) {
		const group = record(value);
		if (!group) continue;
		identities.push(group);
		for (const collection of [group.lanes, group.takes, group.compRegions]) {
			const entries = values(collection);
			remaining -= entries.length;
			if (remaining < 0) return new Map();
			for (const item of entries) {
				const entry = record(item);
				if (entry) identities.push(entry);
			}
		}
	}
	return exactRecordIdIndex(identities);
}

function exactSavedLaneOrderOwners(saved: readonly unknown[]): ReadonlyMap<unknown, DataRecord | null> {
	const owners = new Map<unknown, DataRecord | null>();
	let remaining = TAKE_COMP_MAXIMUM_ENTITIES - saved.length;
	for (const value of saved) {
		const group = record(value);
		if (!group) continue;
		const order = values(group.laneOrder);
		remaining -= order.length;
		if (remaining < 0) return new Map();
		for (const id of order) owners.set(id, owners.has(id) ? null : group);
	}
	return owners;
}

function findTakeSource(id: unknown, sources: unknown): DataRecord | null {
	return record(values(sources).find(value => record(value)?.id === id));
}

function isVerifiedTakeSource(source: DataRecord | null | undefined): source is DataRecord {
	return source?.kind === 'audio' && typeof source.contentSha256 === 'string' && !externalMediaForSource(source);
}

function restoreWholeSourceTakeStarts(group: DataRecord, slots: readonly number[], sources: unknown): DataRecord {
	const takes = values(group.takes).slice();
	let sourceIndex: ReadonlyMap<unknown, DataRecord | null> | undefined;
	if (slots.length > 1) {
		const required = new Set(slots.map(slot => record(takes[slot])!.sourceId));
		const candidates: DataRecord[] = [];
		for (const value of values(sources)) {
			const source = record(value);
			if (source && required.has(source.id)) candidates.push(source);
		}
		sourceIndex = exactRecordIdIndex(candidates);
	}
	for (const slot of slots) {
		const take = record(takes[slot])!;
		const source = sourceIndex ? sourceIndex.get(take.sourceId) : findTakeSource(take.sourceId, sources);
		if (!isVerifiedTakeSource(source)
			|| !sampleFrame(take.startSample) || !sampleFrame(take.endSample) || take.endSample <= take.startSample
			|| source.frameCount !== take.endSample - take.startSample) {
			throw new RangeError('The retained audio source does not establish a unique start for this take.');
		}
		takes[slot] = { ...take, sourceStartSample: 0 };
	}
	return { ...group, takes };
}

function repairCompRegionEnds(group: DataRecord): GroupOmission | null {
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
		witness: { ...group, compRegions: checked }, omitted, collection: 'compRegions', reason: 'Omitted a comp region with an invalid end.' } : null;
}

/** An unused take with an invalid offset cannot change the comp once removed. */
function repairUnusedTakeOffsets(group: DataRecord): GroupOmission | null {
	const takes = values(group.takes);
	const regions = values(group.compRegions);
	if (takes.length < 2 || takes.length > TAKE_COMP_MAXIMUM_ENTITIES || !regions.length
		|| regions.length > TAKE_COMP_MAXIMUM_ENTITIES || !takes.some(value => negativeOffset(record(value)?.sourceStartSample))) return null;
	const used = new Set(regions.map(region => record(region)?.takeId));
	const remaining: unknown[] = [];
	const witness = takes.slice();
	const omitted: number[] = [];
	const removedLanes = new Set<string>();
	for (const [index, value] of takes.entries()) {
		const take = record(value);
		if (!take || !negativeOffset(take.sourceStartSample)) { remaining.push(value); continue; }
		if (typeof take.id !== 'string' || typeof take.laneId !== 'string' || used.has(take.id)) return null;
		// Use zero only to validate the original owner's geometry and identities before omitting the take.
		witness[index] = { ...take, sourceStartSample: 0 };
		omitted.push(index);
		removedLanes.add(take.laneId);
	}
	return { retained: keepTakeLanes(group, remaining, removedLanes), witness: { ...group, takes: witness },
		omitted, collection: 'takes', reason: 'Omitted an unused take with an invalid source start.' };
}

function keepTakeLanes(group: DataRecord, takes: readonly unknown[], removedLanes: Set<string>): DataRecord {
	for (const take of takes) {
		const laneId = record(take)?.laneId;
		if (typeof laneId === 'string') removedLanes.delete(laneId);
	}
	const retainsLane = (id: unknown): boolean => typeof id !== 'string' || !removedLanes.has(id);
	return { ...group, takes, lanes: values(group.lanes).filter(lane => retainsLane(record(lane)?.id)),
		...(Array.isArray(group.laneOrder) ? { laneOrder: values(group.laneOrder).filter(retainsLane) } : {}),
	};
}

function negativeOffset(value: unknown): boolean {
	return typeof value === 'number' && Number.isSafeInteger(value) && value < 0;
}

function sampleFrame(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function values(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
function record(value: unknown): DataRecord | null {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as DataRecord : null;
}

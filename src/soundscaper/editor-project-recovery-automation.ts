/* SPDX-License-Identifier: AGPL-3.0-only */

import { recoveryRecord as record } from './editor-project-recovery-values.ts';
import {
	AUTOMATION_LANE_MAXIMUM_LANES_V21,
	AUTOMATION_LANE_MAXIMUM_POINTS_V21,
	normalizeAutomationLaneV21,
} from '../common/editor/automation-lane-v21.ts';
import { effectParameterInventory, stripParameterDescriptor } from '../common/editor/effect-parameter-descriptors.ts';
import { exactRecordIdIndex } from '../common/editor/exact-record-id-index.ts';
import type { InterpolationShape } from '../common/editor/interpolation-curve.ts';
import { mixerEndpointKeyV21, mixerNodeEffectsV21 } from '../common/editor/mixer-graph-v21.ts';
import { canonicalParameterAddressKey, normalizeParameterAddress, type ParameterAddress, type ParameterDescriptor } from '../common/editor/parameter-address.ts';
import { readClosedDomainRecord } from '../common/foundation/closed-domain-value.ts';
import type { SoundscaperProject } from './editor-project.ts';
import { arrayOrEmpty } from '../common/foundation/array-admission.ts';

type DataRecord = Readonly<Record<string, unknown>>;
const MAXIMUM_CACHED_EFFECT_INVENTORIES = 32;

/** Recover segment data between intact, unambiguously owned automation points. */
export function createSoundscaperRecoveryAutomationRepair(value: unknown, project: SoundscaperProject,
	note: (path: string, reason: string) => void,
): ((value: unknown, path: string, admit: (candidate: unknown) => boolean) => boolean) | undefined {
	if (!Array.isArray(value) || !value.length || value.length > AUTOMATION_LANE_MAXIMUM_LANES_V21) return undefined;
	const lanes: readonly unknown[] = value;
	let byId: ReadonlyMap<unknown, DataRecord | null> | undefined;
	let byAddress: ReadonlyMap<unknown, Readonly<{ id: string }> | null> | undefined;
	let mixerEffects: ReturnType<typeof mixerNodeEffectsV21> | undefined;
	const effectsForMixerNode = (id: string) => (mixerEffects ??= mixerNodeEffectsV21(project.mixer)).get(id);
	const effectDescriptors = new Map<string, readonly ParameterDescriptor[]>();
	return (value, path, admit) => {
		const lane = record(value);
		if (!lane || typeof lane.id !== 'string' || !Array.isArray(lane.points)) return false;
		const points: readonly unknown[] = lane.points;
		const segments: readonly unknown[] | null = Array.isArray(lane.segments) ? lane.segments : null;
		const missingSegments = !Object.hasOwn(lane, 'segments');
		if (!points.length || points.length > AUTOMATION_LANE_MAXIMUM_POINTS_V21
			|| (!missingSegments && (!segments || points.length < 2 || segments.length !== points.length - 1))) return false;
		let repaired: unknown[];
		const reset: number[] = [];
		let addressKey: string;
		try {
			const address = normalizeParameterAddress(lane.address);
			addressKey = canonicalParameterAddressKey(address);
			const descriptor = recoveryParameterDescriptor(project, address, addressKey, effectsForMixerNode, effectDescriptors);
			if (!descriptor) return false;
			const discrete = descriptor.taper === 'discrete';
			const fallback: InterpolationShape = { kind: discrete ? 'hold' : 'linear' };
			// A discrete parameter requires Hold throughout, and a single point requires no segments.
			if (missingSegments && points.length > 1 && !discrete) return false;
			repaired = segments ? [...segments] : Array.from({ length: points.length - 1 }, () => fallback);
			// Prove the complete point list and lane fields before testing shapes between neighboring points.
			normalizeAutomationLaneV21({ ...lane, segments: segments?.map(() => fallback) ?? repaired }, { descriptor });
			for (const [index, segment] of (segments ?? []).entries()) {
				try {
					const shape = record(segment);
					const kind: unknown = shape && Object.getOwnPropertyDescriptor(shape, 'kind')?.value;
					// Simple shapes have no control geometry beyond the already proven endpoints.
					if (kind === 'hold' || (!discrete && (kind === 'linear' || kind === 'eased'))) {
						readClosedDomainRecord(segment, 'automation segment', ['kind']);
						continue;
					}
					normalizeAutomationLaneV21({ ...lane, points: points.slice(index, index + 2), segments: [segment] }, { descriptor });
				} catch {
					repaired[index] = fallback;
					reset.push(index);
				}
			}
		} catch { return false; }
		if (!missingSegments && !reset.length) return false;
		if (!byId || !byAddress) {
			const records = lanes.map(record).filter(candidate => candidate !== null);
			byId = exactRecordIdIndex(records);
			byAddress = exactRecordIdIndex(records.flatMap(candidate => {
				try { return [{ id: canonicalParameterAddressKey(candidate.address) }]; }
				catch { return []; }
			}));
		}
		if (byId.get(lane.id) !== lane || !byAddress.get(addressKey) || !admit({ ...lane, segments: repaired })) return false;
		if (missingSegments) note(`${path}.segments`, 'Restored the missing segment list from the saved points and parameter.');
		for (const index of reset) note(`${path}.segments[${index}]`, 'Reset an invalid automation segment to its parameter default.');
		return true;
	};
}

function recoveryParameterDescriptor(project: SoundscaperProject, address: ParameterAddress, key: string,
	effectsForMixerNode: (id: string) => readonly DataRecord[] | undefined,
	effectDescriptors: Map<string, readonly ParameterDescriptor[]>,
) {
	if (address.kind !== 'effect') return stripParameterDescriptor(address);
	const { strip, effectId } = address;
	const inventoryKey = JSON.stringify([mixerEndpointKeyV21(strip), effectId]);
	let descriptors = effectDescriptors.get(inventoryKey);
	if (!descriptors) {
		const ownedEffects = strip.kind === 'master' ? project.master.effects : strip.kind === 'track'
			? project.tracks.find(({ id }) => id === strip.id)?.effects : effectsForMixerNode(strip.id);
		const effects: readonly unknown[] = arrayOrEmpty(ownedEffects);
		const effect = record(effects.find(candidate => record(candidate)?.id === effectId));
		if (!effect) return undefined;
		({ descriptors } = effectParameterInventory(strip, effect, { sampleRate: project.sampleRate }));
		if (effectDescriptors.size < MAXIMUM_CACHED_EFFECT_INVENTORIES) effectDescriptors.set(inventoryKey, descriptors);
	}
	return descriptors.find(descriptor => descriptor.id === key);
}

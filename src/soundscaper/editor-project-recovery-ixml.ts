/* SPDX-License-Identifier: AGPL-3.0-only */

import { normalizeIxmlMetadata, parseIxmlPayload } from '../common/editor/ixml.ts';
import { sameProjectSnapshot } from '../common/editor/storage/project-snapshot-equality.ts';

type DataRecord = Readonly<Record<string, unknown>>;
type InventoryRepair = Readonly<{ index: number; missing: boolean }>;

/** Use the saved recorder XML when it agrees with every undamaged projected field. */
export function repairRecoveryIxml(value: unknown): Readonly<{
	metadata: DataRecord; repairs: readonly InventoryRepair[]; restoredSyncPoints: boolean; restoredTracks: boolean;
	trackRepairs: readonly InventoryRepair[];
}> | null {
	const saved = record(value);
	if (typeof saved?.rawXml !== 'string' || !saved.rawXml) return null;
	const inventory = saved.syncPoints;
	const points: readonly unknown[] | null = Array.isArray(inventory) ? inventory : null;
	if (!points && record(inventory)) return null;
	const tracks = saved.tracks;
	const trackRows: readonly unknown[] | null = Array.isArray(tracks) ? tracks : null;
	const restoredTracks = tracks != null && !trackRows && !record(tracks);
	const trackRepairs: InventoryRepair[] = [];
	for (const [index, value] of (trackRows ?? []).entries()) {
		const track = record(value);
		if (value === null) trackRepairs.push({ index, missing: true });
		else if (track && !validTrackChannelIndex(track.channelIndex)) trackRepairs.push({ index, missing: false });
	}
	const repairs: InventoryRepair[] = [];
	for (const [index, value] of (points ?? []).entries()) {
		if (value === null) {
			repairs.push({ index, missing: true });
			continue;
		}
		const point = record(value);
		if (!point) return null;
		try { normalizeIxmlMetadata({ syncPoints: [{ sampleCount: point.sampleCount as string }] }); }
		catch { repairs.push({ index, missing: false }); }
	}
	if (points && !repairs.length && !restoredTracks && !trackRepairs.length) return null;
	try {
		const parsed = parseIxmlPayload(new TextEncoder().encode(saved.rawXml));
		if (points && parsed.syncPoints.length !== points.length) return null;
		if (trackRows && parsed.tracks.length !== trackRows.length) return null;
		const syncPoints = points?.slice() ?? [...parsed.syncPoints];
		for (const { index, missing } of repairs) {
			const original = parsed.syncPoints[index]!;
			syncPoints[index] = missing ? original : { ...record(points?.[index]), sampleCount: original.sampleCount };
		}
		const repairedTracks = trackRepairs.length ? trackRows?.slice() : undefined;
		if (repairedTracks) for (const { index, missing } of trackRepairs) {
			const original = parsed.tracks[index]!;
			repairedTracks[index] = missing ? original : { ...record(repairedTracks[index]), channelIndex: original.channelIndex };
		}
		const metadata = { ...saved, syncPoints, tracks: restoredTracks ? parsed.tracks : repairedTracks ?? tracks };
		return sameProjectSnapshot(metadata, parsed)
			? { metadata, repairs, restoredSyncPoints: points === null, restoredTracks, trackRepairs } : null;
	} catch { return null; }
}

function validTrackChannelIndex(value: unknown): boolean {
	if (value == null) return true;
	try {
		const channelIndex = Number(value);
		return Number.isSafeInteger(channelIndex) && channelIndex > 0;
	} catch { return false; }
}

function record(value: unknown): DataRecord | null {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as DataRecord : null;
}

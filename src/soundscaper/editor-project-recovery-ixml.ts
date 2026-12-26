/* SPDX-License-Identifier: AGPL-3.0-only */

import { normalizeIxmlMetadata, parseIxmlPayload } from '../common/editor/ixml.ts';
import { sameProjectSnapshot } from '../common/editor/storage/project-snapshot-equality.ts';

type DataRecord = Readonly<Record<string, unknown>>;
type SyncPointRepair = Readonly<{ index: number; missing: boolean }>;

/** Use the saved recorder XML when it agrees with every undamaged projected field. */
export function repairRecoveryIxml(value: unknown): Readonly<{
	metadata: DataRecord; repairs: readonly SyncPointRepair[]; restoredSyncPoints: boolean; restoredTracks: boolean;
	missingTrackSlots: readonly number[];
}> | null {
	const saved = record(value);
	if (typeof saved?.rawXml !== 'string' || !saved.rawXml) return null;
	const inventory = saved.syncPoints;
	const points: readonly unknown[] | null = Array.isArray(inventory) ? inventory : null;
	if (!points && record(inventory)) return null;
	const tracks = saved.tracks;
	const trackRows: readonly unknown[] | null = Array.isArray(tracks) ? tracks : null;
	const restoredTracks = tracks != null && !trackRows && !record(tracks);
	const missingTrackSlots: number[] = [];
	for (const [index, track] of (trackRows ?? []).entries()) if (track === null) missingTrackSlots.push(index);
	const repairs: SyncPointRepair[] = [];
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
	if (points && !repairs.length && !restoredTracks && !missingTrackSlots.length) return null;
	try {
		const parsed = parseIxmlPayload(new TextEncoder().encode(saved.rawXml));
		if (points && parsed.syncPoints.length !== points.length) return null;
		if (trackRows && parsed.tracks.length !== trackRows.length) return null;
		const syncPoints = points?.slice() ?? [...parsed.syncPoints];
		for (const { index, missing } of repairs) {
			const original = parsed.syncPoints[index]!;
			syncPoints[index] = missing ? original : { ...record(points?.[index]), sampleCount: original.sampleCount };
		}
		const repairedTracks = missingTrackSlots.length ? trackRows?.map((row, index) => row === null ? parsed.tracks[index] : row) : tracks;
		const metadata = { ...saved, syncPoints, tracks: restoredTracks ? parsed.tracks : repairedTracks };
		return sameProjectSnapshot(metadata, parsed)
			? { metadata, repairs, restoredSyncPoints: points === null, restoredTracks, missingTrackSlots } : null;
	} catch { return null; }
}

function record(value: unknown): DataRecord | null {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as DataRecord : null;
}

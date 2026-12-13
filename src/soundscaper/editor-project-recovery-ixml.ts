/* SPDX-License-Identifier: AGPL-3.0-only */

import { normalizeIxmlMetadata, parseIxmlPayload } from '../common/editor/ixml.ts';
import { sameProjectSnapshot } from '../common/editor/storage/project-snapshot-equality.ts';

type DataRecord = Readonly<Record<string, unknown>>;
type SyncPointRepair = Readonly<{ index: number; missing: boolean }>;

/** Use the saved recorder XML when it agrees with every undamaged projected field. */
export function repairRecoveryIxmlSyncPoints(value: unknown): Readonly<{
	metadata: DataRecord; repairs: readonly SyncPointRepair[];
}> | null {
	const saved = record(value);
	if (typeof saved?.rawXml !== 'string' || !saved.rawXml || !Array.isArray(saved.syncPoints)) return null;
	const points: readonly unknown[] = saved.syncPoints;
	const repairs: SyncPointRepair[] = [];
	for (const [index, value] of points.entries()) {
		if (value === null) {
			repairs.push({ index, missing: true });
			continue;
		}
		const point = record(value);
		if (!point) return null;
		try { normalizeIxmlMetadata({ syncPoints: [{ sampleCount: point.sampleCount as string }] }); }
		catch { repairs.push({ index, missing: false }); }
	}
	if (!repairs.length) return null;
	try {
		const parsed = parseIxmlPayload(new TextEncoder().encode(saved.rawXml));
		if (parsed.syncPoints.length !== points.length) return null;
		const syncPoints = points.slice();
		for (const { index, missing } of repairs) {
			const original = parsed.syncPoints[index]!;
			syncPoints[index] = missing ? original : { ...record(points[index]), sampleCount: original.sampleCount };
		}
		const metadata = { ...saved, syncPoints };
		return sameProjectSnapshot(metadata, parsed) ? { metadata, repairs } : null;
	} catch { return null; }
}

function record(value: unknown): DataRecord | null {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as DataRecord : null;
}

/* SPDX-License-Identifier: AGPL-3.0-only */

import type { DatabaseSync } from 'node:sqlite';
import type { SoundscaperDeliveryQueueRow } from './soundscaper-delivery-service-contract.ts';

type DeliveryQueuePosition = Readonly<{
	readonly position: number;
	readonly state: SoundscaperDeliveryQueueRow['state'];
	readonly size: number;
	readonly lastPosition: number;
	readonly occupiedPositions: number;
}>;

/** Prepare a move against the current saved order for the caller's writer transaction. */
export function prepareSoundscaperDeliveryQueueMove(database: DatabaseSync, jobId: string, position: number) {
	const target = database.prepare(`
		SELECT state, position,
			(SELECT COUNT(*) FROM delivery_queue) AS size,
			(SELECT MAX(position) FROM delivery_queue) AS lastPosition,
			(SELECT COUNT(*) FROM (SELECT DISTINCT position FROM delivery_queue)) AS occupiedPositions
		FROM delivery_queue WHERE job_id = ?
	`).get(jobId) as DeliveryQueuePosition | undefined;
	if (!target) throw new Error('The Soundscaper delivery job does not exist.');
	if (target.state !== 'queued' && target.state !== 'needs-authorization') {
		throw new Error('Only an unstarted delivery can be reordered.');
	}
	if (!Number.isSafeInteger(position) || position < 0 || position >= target.size) {
		throw new RangeError('The delivery queue position is outside the queue.');
	}
	const dense = target.occupiedPositions === target.size && target.lastPosition === target.size - 1;
	return {
		state: target.state,
		apply(now: () => number) {
			if (!dense) {
				reindexDeliveryQueue(database, jobId, position, now);
				return;
			}
			if (target.position === position) return;
			const towardStart = position < target.position;
			database.prepare(`
				UPDATE delivery_queue SET position = CASE WHEN job_id = ? THEN ? ELSE position + ? END,
					updated_at_ms = MAX(updated_at_ms, ?) WHERE position BETWEEN ? AND ?
			`).run(jobId, position, towardStart ? 1 : -1, now(), Math.min(position, target.position), Math.max(position, target.position));
		},
	};
}

/** Preserve saved relative ordering and repair gaps or ties in older queues. */
function reindexDeliveryQueue(database: DatabaseSync, jobId: string, position: number, now: () => number) {
	const ordered = database.prepare('SELECT job_id, position FROM delivery_queue ORDER BY position')
		.all() as Pick<SoundscaperDeliveryQueueRow, 'job_id' | 'position'>[];
	const from = ordered.findIndex(row => row.job_id === jobId);
	const target = ordered[from];
	if (!target) throw new Error('The Soundscaper delivery job does not exist.');
	ordered.splice(from, 1);
	ordered.splice(position, 0, target);
	const moves = ordered.flatMap((row, index) => row.position === index ? [] : [[row.job_id, index]]);
	if (moves.length === 0) return;
	database.prepare(`
		UPDATE delivery_queue SET position = json_extract(move.value, '$[1]'), updated_at_ms = MAX(updated_at_ms, ?)
		FROM json_each(?) AS move WHERE delivery_queue.job_id = json_extract(move.value, '$[0]')
	`).run(now(), JSON.stringify(moves));
}

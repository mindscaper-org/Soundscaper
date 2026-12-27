/* SPDX-License-Identifier: AGPL-3.0-only */

import type { DatabaseSync, StatementSync } from 'node:sqlite';

import type { SoundscaperDeliveryDescriptionV1, SoundscaperDeliveryResultV1 } from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import type { DeliveryReport } from '../src/common/editor/delivery-report.ts';
import {
	assertSoundscaperDeliveryWriterLease,
	type SoundscaperDeliveryWriterLease,
} from './soundscaper-delivery-database.ts';
import {
	soundscaperDeliveryId,
	type SoundscaperDeliveryCommittedReceipt,
	type SoundscaperDeliveryEvent,
	type SoundscaperDeliveryAttemptReportRow,
	type SoundscaperDeliveryPersistedState,
	type SoundscaperDeliveryPreparedReceipt,
	type SoundscaperDeliveryQueueAttempt,
	type SoundscaperDeliveryQueueRow,
	type SoundscaperDeliveryStagingAttempt,
} from './soundscaper-delivery-service-contract.ts';

const RETAINED_EVENTS = 10_000;
const RUNNING_CLAIM_FILTER = "claim_id = ? AND state = 'running'";
const STAGING_ATTEMPT_COLUMNS = `job_id, attempt, state, claim_id, destination_grant_id, staging_name,
	staging_volume_identity, staging_file_identity, staging_recovery_token, staged_byte_length, staged_sha256`;
type DeliveryClaimCandidate = SoundscaperDeliveryQueueAttempt & Pick<SoundscaperDeliveryQueueRow, 'project_id' | 'description_json'>;

export interface SoundscaperDeliveryInsertItem {
	readonly jobId: string;
	readonly description: SoundscaperDeliveryDescriptionV1;
	readonly batch: Readonly<{
		batchId: string;
		member: Readonly<Record<string, unknown>>;
	}> | null;
}

export class SoundscaperDeliveryQueueRepository {
	readonly #database: DatabaseSync;
	readonly #lease: () => SoundscaperDeliveryWriterLease;
	readonly #now: () => number;
	#eventWrites: Readonly<{ advance: StatementSync; insert: StatementSync; prune: StatementSync }> | undefined;
	#selectEvents: StatementSync | undefined;
	#selectCurrentAttempt: StatementSync | undefined;
	#selectStagingAttempt: StatementSync | undefined;
	#selectPublicationClaim: StatementSync | undefined;
	#selectPage: StatementSync | undefined;
	#selectPageReports: StatementSync | undefined;
	#selectPauseState: StatementSync | undefined;
	readonly #claimReads: { eligibility?: StatementSync; order?: StatementSync; candidate?: StatementSync } = {};
	#selectRunningClaimIdentity: StatementSync | undefined;
	#selectRunningAttempt: StatementSync | undefined;
	#selectStagingName: StatementSync | undefined;
	#writeClaim: StatementSync | undefined;
	#writeProgress: StatementSync | undefined;

	constructor(
		database: DatabaseSync,
		lease: () => SoundscaperDeliveryWriterLease,
		now: () => number,
	) {
		this.#database = database;
		this.#lease = lease;
		this.#now = now;
	}

	mutation<Result>(
		type: string,
		jobId: string | null,
		state: SoundscaperDeliveryPersistedState | null,
		operation: () => Result,
	): Result {
		this.#database.exec('BEGIN IMMEDIATE');
		try {
			assertSoundscaperDeliveryWriterLease(this.#database, this.#lease(), this.#now());
			const result = operation();
			// A conditional mutation returns false when it changes no state.
			if (result !== false) this.#insertEvent(type, jobId, state);
			this.#database.exec('COMMIT');
			return result;
		} catch (error) {
			this.#database.exec('ROLLBACK');
			throw error;
		}
	}

	insert(items: readonly SoundscaperDeliveryInsertItem[]): void {
		const now = this.#now();
		this.mutation('batch-enqueued', null, 'queued', () => {
			const selectPosition = this.#database.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS position FROM delivery_queue');
			const firstPosition = Number(selectPosition.get()!.position);
			const insert = this.#database.prepare(`
				INSERT INTO delivery_queue (
					job_id, description_json, label, project_id, project_revision, project_sha256,
					destination_grant_id, batch_id, batch_member_json, state, position, attempt,
					progress, claim_id, staging_name, staging_volume_identity,
					staging_file_identity, staging_recovery_token, final_name, staged_byte_length,
					staged_sha256, last_failure_code, result_json, created_at_ms, updated_at_ms
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?)
			`);
			for (const [index, { description, batch, jobId }] of items.entries()) {
				if (insert.run(
					jobId, JSON.stringify(description), description.label,
					description.projectIdentity.projectId, description.projectIdentity.projectRevision,
					description.projectIdentity.projectSha256, description.destinationGrantId,
					batch?.batchId ?? null, batch ? JSON.stringify(batch.member) : null,
					firstPosition + index, now, now,
				).changes !== 1) throw new Error('The Soundscaper delivery job insert did not write its queue row.');
			}
		});
	}

	row(jobId: unknown): SoundscaperDeliveryQueueRow {
		const row = this.#database.prepare('SELECT * FROM delivery_queue WHERE job_id = ?')
			.get(soundscaperDeliveryId(jobId, 'job')) as SoundscaperDeliveryQueueRow | undefined;
		if (!row) throw new Error('The Soundscaper delivery job does not exist.');
		return row;
	}

	stagingAttempt(jobId: unknown): SoundscaperDeliveryStagingAttempt {
		const select = this.#selectStagingAttempt ??= this.#database.prepare(`
			SELECT ${STAGING_ATTEMPT_COLUMNS} FROM delivery_queue WHERE job_id = ?
		`);
		const row = select.get(soundscaperDeliveryId(jobId, 'job')) as SoundscaperDeliveryStagingAttempt | undefined;
		if (!row) throw new Error('The Soundscaper delivery job does not exist.');
		return row;
	}

	currentStagingAttempt(previous: SoundscaperDeliveryQueueAttempt): SoundscaperDeliveryStagingAttempt | null {
		const current = this.stagingAttempt(previous.job_id);
		return current.attempt === previous.attempt && current.claim_id === previous.claim_id
			&& current.state === previous.state ? current : null;
	}

	matchesCurrentAttempt(previous: SoundscaperDeliveryQueueAttempt): boolean {
		const select = this.#selectCurrentAttempt ??= this.#database.prepare(`
			SELECT state = ? AND attempt = ? AND claim_id IS ? AS active
			FROM delivery_queue WHERE job_id = ?
		`);
		const row = select.get(previous.state, previous.attempt, previous.claim_id, soundscaperDeliveryId(previous.job_id, 'job'));
		if (!row) throw new Error('The Soundscaper delivery job does not exist.');
		return row.active === 1;
	}

	matchesActivePublicationClaim(expected: Pick<SoundscaperDeliveryQueueRow,
		'job_id' | 'claim_id' | 'staging_name' | 'staging_recovery_token'>): boolean {
		const select = this.#selectPublicationClaim ??= this.#database.prepare(`
			SELECT state = 'running' AND claim_id IS ? AND staging_name IS ? AND staging_recovery_token IS ? AS active
			FROM delivery_queue WHERE job_id = ?
		`);
		const row = select.get(expected.claim_id, expected.staging_name, expected.staging_recovery_token,
			soundscaperDeliveryId(expected.job_id, 'job'));
		if (!row) throw new Error('The Soundscaper delivery job does not exist.');
		return row.active === 1;
	}

	requireRunningClaim(claimId: unknown, projection?: 'job-id'): Pick<SoundscaperDeliveryQueueRow, 'job_id'> {
		const id = soundscaperDeliveryId(claimId, 'claim');
		const select = projection === 'job-id'
			? (this.#selectRunningClaimIdentity ??= this.#database.prepare(`SELECT job_id FROM delivery_queue WHERE ${RUNNING_CLAIM_FILTER}`))
			: this.#database.prepare(`SELECT ${STAGING_ATTEMPT_COLUMNS}, description_json, final_name FROM delivery_queue WHERE ${RUNNING_CLAIM_FILTER}`);
		return this.#readRunningClaim(select, id) as Pick<SoundscaperDeliveryQueueRow, 'job_id'>;
	}

	requireRunningAttempt(claimId: unknown): SoundscaperDeliveryQueueAttempt & Pick<SoundscaperDeliveryQueueRow, 'staging_name'> {
		const id = soundscaperDeliveryId(claimId, 'claim');
		const select = this.#selectRunningAttempt ??= this.#database.prepare(`
			SELECT job_id, attempt, state, claim_id, destination_grant_id, staging_name
			FROM delivery_queue WHERE ${RUNNING_CLAIM_FILTER}
		`);
		return this.#readRunningClaim(select, id) as SoundscaperDeliveryQueueAttempt & Pick<SoundscaperDeliveryQueueRow, 'staging_name'>;
	}

	#readRunningClaim(select: StatementSync, id: string) {
		const row = select.get(id);
		if (!row) throw new Error('The Soundscaper delivery claim is stale or unknown.');
		return row;
	}

	runningAttempts(): SoundscaperDeliveryStagingAttempt[] {
		return this.#database.prepare(`SELECT ${STAGING_ATTEMPT_COLUMNS} FROM delivery_queue WHERE state = 'running'`)
			.all() as SoundscaperDeliveryStagingAttempt[];
	}

	revocationCandidates(grantId: string): SoundscaperDeliveryQueueAttempt[] {
		return this.#database.prepare(`
			SELECT job_id, attempt, state, claim_id, destination_grant_id
			FROM delivery_queue WHERE destination_grant_id = ?
				AND state IN ('queued', 'running') ORDER BY position
		`).all(grantId) as SoundscaperDeliveryQueueAttempt[];
	}

	reauthorizationCandidates(grantId: string): SoundscaperDeliveryStagingAttempt[] {
		return this.#database.prepare(`
			SELECT ${STAGING_ATTEMPT_COLUMNS} FROM delivery_queue WHERE destination_grant_id = ?
				AND state = 'needs-authorization' ORDER BY position
		`).all(grantId) as SoundscaperDeliveryStagingAttempt[];
	}

	*claimCandidates(projectId: string, expectedJobId?: string): Iterable<DeliveryClaimCandidate> {
		const candidates = expectedJobId === undefined
			? (this.#claimReads.order ??= this.#database.prepare("SELECT job_id FROM delivery_queue WHERE state = 'queued' AND project_id = ? ORDER BY position"))
				.all(projectId) as { job_id: string }[]
			: [{ job_id: expectedJobId }];
		const select = this.#claimReads.candidate ??= this.#database.prepare(`
			SELECT job_id, attempt, state, claim_id, destination_grant_id, project_id, description_json FROM delivery_queue WHERE job_id = ?
		`);
		for (const { job_id } of candidates) {
			const row = select.get(soundscaperDeliveryId(job_id, 'job')) as DeliveryClaimCandidate | undefined;
			if (!row) throw new Error('The Soundscaper delivery job does not exist.');
			if (row.state === 'queued' && row.project_id === projectId) yield row;
		}
	}

	page(after: number, limit: number): Readonly<{ rows: readonly SoundscaperDeliveryQueueRow[]; hasMore: boolean }> {
		const select = this.#selectPage ??= this.#database.prepare(`
			SELECT *, EXISTS (
				SELECT 1 FROM delivery_queue WHERE position > ? LIMIT 1 OFFSET ?
			) AS has_more
			FROM delivery_queue WHERE position > ? ORDER BY position, created_at_ms LIMIT ?
		`);
		const rows = select.all(after, limit, after, limit) as Array<SoundscaperDeliveryQueueRow & { has_more: number }>;
		return { rows, hasMore: rows[0]?.has_more === 1 };
	}

	paused(): boolean {
		const select = this.#selectPauseState ??= this.#database.prepare(
			'SELECT paused FROM delivery_queue_state WHERE singleton = 1',
		);
		const row = select.get() as Record<string, unknown>;
		return Number(row.paused) === 1;
	}

	canClaim(): boolean {
		const select = this.#claimReads.eligibility ??= this.#database.prepare(`
			SELECT 1 FROM delivery_queue_state WHERE singleton = 1 AND paused = 0
				AND NOT EXISTS (SELECT 1 FROM delivery_queue WHERE state = 'running')
		`);
		return select.get() !== undefined;
	}

	events(after: number, limit: number): Readonly<{ rows: readonly SoundscaperDeliveryEvent[]; hasMore: boolean }> {
		const select = this.#selectEvents ??= this.#database.prepare(`
			SELECT sequence, event_json, created_at_ms FROM delivery_events
			WHERE sequence > ? ORDER BY sequence LIMIT ?
		`);
		const rows = select.all(after, limit + 1) as Record<string, unknown>[];
		const hasMore = rows.length > limit;
		if (hasMore) rows.pop();
		const events = rows.map((row) => {
			const event = JSON.parse(String(row.event_json)) as Omit<SoundscaperDeliveryEvent, 'sequence' | 'createdAtMs'>;
			return Object.freeze({ ...event, sequence: Number(row.sequence), createdAtMs: Number(row.created_at_ms) });
		});
		return { rows: Object.freeze(events), hasMore };
	}

	attemptReports(jobId: string): readonly SoundscaperDeliveryAttemptReportRow[] {
		return this.#database.prepare(`
			SELECT attempt, outcome, failure_code, report_json
			FROM delivery_attempt_reports WHERE job_id = ? ORDER BY attempt
		`).all(jobId) as SoundscaperDeliveryAttemptReportRow[];
	}

	attemptReportsForJobs(jobIds: readonly string[]): ReadonlyMap<string, readonly SoundscaperDeliveryAttemptReportRow[]> {
		const byJob = new Map<string, SoundscaperDeliveryAttemptReportRow[]>();
		if (jobIds.length === 0) return byJob;
		const select = this.#selectPageReports ??= this.#database.prepare(`
			SELECT job_id, attempt, outcome, failure_code, report_json FROM delivery_attempt_reports
			WHERE job_id IN (SELECT value FROM json_each(?)) ORDER BY job_id, attempt
		`);
		const rows = select.all(JSON.stringify(jobIds)) as Array<SoundscaperDeliveryAttemptReportRow & { job_id: string }>;
		for (const row of rows) {
			const reports = byJob.get(row.job_id);
			if (reports) reports.push(row);
			else byJob.set(row.job_id, [row]);
		}
		return byJob;
	}

	claim(jobId: string, claimId: string, expectedAttempt?: number): boolean {
		try {
			this.mutation('claimed', jobId, 'running', () => {
				const update = this.#writeClaim ??= this.#database.prepare(`
					UPDATE delivery_queue SET state = 'running', claim_id = ?, attempt = attempt + 1,
						progress = 0, last_failure_code = NULL,
						updated_at_ms = MAX(updated_at_ms, ?) WHERE job_id = ? AND state = 'queued' AND attempt = COALESCE(?, attempt)
				`);
				if (update.run(claimId, this.#now(), jobId, expectedAttempt ?? null).changes !== 1) throw new SoundscaperDeliveryClaimRaceError();
			});
			return true;
		} catch (error) {
			if (error instanceof SoundscaperDeliveryClaimRaceError) return false;
			throw error;
		}
	}

	progress(jobId: string, progress: number): void {
		this.mutation('progress', jobId, 'running', () => {
			const update = this.#writeProgress ??= this.#database.prepare(`
				UPDATE delivery_queue SET progress = ?, updated_at_ms = MAX(updated_at_ms, ?)
				WHERE job_id = ? AND (progress IS NULL OR progress < ?)
			`);
			if (update.run(progress, this.#now(), jobId, progress).changes === 1) return;
			const saved = this.#database.prepare('SELECT progress FROM delivery_queue WHERE job_id = ?').get(jobId);
			if (!saved) throw new Error('The Soundscaper delivery job does not exist.');
			if (saved.progress === progress) return false;
			throw new RangeError('Soundscaper delivery progress cannot move backwards.');
		});
	}

	prepareWrite(jobId: string, stagingName: string, finalName: string): void {
		this.mutation('write-prepared', jobId, 'running', () => {
			this.#database.prepare(`
				UPDATE delivery_queue SET staging_name = ?, staging_volume_identity = NULL,
					staging_file_identity = NULL, staging_recovery_token = NULL,
					final_name = ?, updated_at_ms = MAX(updated_at_ms, ?) WHERE job_id = ?
			`).run(stagingName, finalName, this.#now(), jobId);
		});
	}

	authenticateWrite(
		jobId: string,
		volumeIdentity: string,
		fileIdentity: string,
		recoveryToken: string,
	): void {
		this.mutation('write-authenticated', jobId, 'running', () => {
			this.#database.prepare(`
				UPDATE delivery_queue SET staging_volume_identity = ?, staging_file_identity = ?,
					staging_recovery_token = ?,
					updated_at_ms = MAX(updated_at_ms, ?) WHERE job_id = ?
			`).run(volumeIdentity, fileIdentity, recoveryToken, this.#now(), jobId);
		});
	}

	sealWrite(jobId: string, byteLength: number, sha256: string): void {
		this.mutation('write-sealed', jobId, 'running', () => {
			this.#database.prepare(`
				UPDATE delivery_queue SET staged_byte_length = ?, staged_sha256 = ?,
					updated_at_ms = MAX(updated_at_ms, ?) WHERE job_id = ?
			`).run(byteLength, sha256, this.#now(), jobId);
		});
	}

	clearStaging(jobId: string, stagingName: string): void {
		const select = this.#selectStagingName ??= this.#database.prepare(
			'SELECT staging_name FROM delivery_queue WHERE job_id = ?',
		);
		const current = select.get(soundscaperDeliveryId(jobId, 'job'));
		if (!current) throw new Error('The Soundscaper delivery job does not exist.');
		if (current.staging_name !== stagingName) return;
		this.mutation('write-cleared', jobId, 'running', () => {
			this.#database.prepare(`
				UPDATE delivery_queue SET staging_name = NULL, staging_volume_identity = NULL,
					staging_file_identity = NULL, staging_recovery_token = NULL, final_name = NULL,
					staged_byte_length = NULL, staged_sha256 = NULL, updated_at_ms = MAX(updated_at_ms, ?) WHERE job_id = ?
			`).run(this.#now(), jobId);
		});
	}

	preparePublication(row: Pick<SoundscaperDeliveryQueueRow,
		'job_id' | 'staging_name' | 'final_name' | 'staged_byte_length' | 'staged_sha256'>, result: SoundscaperDeliveryResultV1): SoundscaperDeliveryPreparedReceipt {
		return this.mutation('publication-prepared', row.job_id, 'running', () => {
			const prepared = Object.freeze({ result, resultJson: JSON.stringify(result) });
			this.#database.prepare(`
				INSERT INTO delivery_publication_journal (
					job_id, staging_name, final_name, byte_length, sha256, result_json, phase, created_at_ms
				) VALUES (?, ?, ?, ?, ?, ?, 'prepared', ?)
			`).run(
				row.job_id, row.staging_name, row.final_name, row.staged_byte_length,
				row.staged_sha256, prepared.resultJson, this.#now(),
			);
			return prepared;
		});
	}

	retirePublication(row: Pick<SoundscaperDeliveryQueueRow, 'job_id' | 'staging_name' | 'state'>, unlinkedName?: string): void {
		this.mutation('publication-retired', row.job_id, row.state, () => {
			const removed = this.#database.prepare(`
				DELETE FROM delivery_publication_journal WHERE job_id = ? AND staging_name = ? AND CASE WHEN ? IS NULL THEN phase = 'prepared' ELSE final_name = ? END
			`).run(row.job_id, row.staging_name, unlinkedName ?? null, unlinkedName ?? null);
			if (removed.changes !== 1) throw new Error('The Soundscaper delivery publication changed before retirement.');
		});
	}

	markPublished(jobId: string): void {
		this.mutation('publication-linked', jobId, 'running', () =>
			this.#database.prepare("UPDATE delivery_publication_journal SET phase = 'published' WHERE job_id = ?").run(jobId));
	}

	journal(jobId: string, projection?: 'exists' | 'final_name'): Record<string, unknown> | undefined {
		const sql = projection
			? `SELECT ${projection === 'exists' ? '1' : projection} FROM delivery_publication_journal WHERE job_id = ?`
			: 'SELECT j.*, q.description_json FROM delivery_publication_journal j JOIN delivery_queue q USING (job_id) WHERE job_id = ?';
		return this.#database.prepare(sql).get(jobId) as Record<string, unknown> | undefined;
	}
	journalJobs(): { job_id: string }[] {
		return this.#database.prepare('SELECT job_id FROM delivery_publication_journal ORDER BY created_at_ms').all() as { job_id: string }[];
	}

	settleCompleted(jobId: string, result: SoundscaperDeliveryResultV1, prepared?: SoundscaperDeliveryPreparedReceipt): SoundscaperDeliveryCommittedReceipt {
		return this.mutation('completed', jobId, 'completed', () => {
			const resultJson = prepared?.result === result ? prepared.resultJson : JSON.stringify(result);
			const receipt = Object.freeze({ result, resultJson, reportJson: JSON.stringify(result.report) });
			this.#appendAttemptReport(jobId, 'completed', null, receipt.reportJson);
			this.#database.prepare(`
				UPDATE delivery_queue SET state = 'completed', result_json = ?, report_json = ?, claim_id = NULL,
					staging_name = NULL, staging_volume_identity = NULL,
					staging_file_identity = NULL, staging_recovery_token = NULL,
					progress = 1, last_failure_code = NULL, updated_at_ms = MAX(updated_at_ms, ?)
				WHERE job_id = ?
			`).run(receipt.resultJson, receipt.reportJson, this.#now(), jobId);
			this.#database.prepare('DELETE FROM delivery_publication_journal WHERE job_id = ?').run(jobId);
			return receipt;
		});
	}

	settleFailed(jobId: string, failureCode: string, report: DeliveryReport | null): void {
		this.mutation('failed', jobId, 'failed', () => {
			const reportJson = report === null ? null : JSON.stringify(report);
			if (reportJson !== null) this.#appendAttemptReport(jobId, 'failed', failureCode, reportJson);
			this.#database.prepare(`
				UPDATE delivery_queue SET state = 'failed', last_failure_code = ?,
					report_json = COALESCE(?, report_json),
					result_json = NULL, claim_id = NULL, progress = NULL,
					staging_name = NULL, staging_volume_identity = NULL,
					staging_file_identity = NULL, staging_recovery_token = NULL,
					final_name = NULL, staged_byte_length = NULL, staged_sha256 = NULL,
					updated_at_ms = MAX(updated_at_ms, ?) WHERE job_id = ?
			`).run(failureCode, reportJson, this.#now(), jobId);
		});
	}

	discardJournalAndSetState(
		jobId: string,
		state: SoundscaperDeliveryPersistedState,
		failureCode: string | null,
		report: DeliveryReport | null = null,
	): void {
		this.mutation('state-changed', jobId, state, () => {
			this.#database.prepare('DELETE FROM delivery_publication_journal WHERE job_id = ?').run(jobId);
			this.#updateState(jobId, state, failureCode, true);
			if (report !== null) {
				const reportJson = JSON.stringify(report);
				this.#appendAttemptReport(jobId, state === 'completed' ? 'completed' : 'failed', failureCode, reportJson);
				this.#database.prepare('UPDATE delivery_queue SET report_json = ? WHERE job_id = ?')
					.run(reportJson, jobId);
			}
		});
	}

	setState(
		jobId: string,
		state: SoundscaperDeliveryPersistedState,
		failureCode: string | null,
		clearStaging = false,
	): void {
		this.mutation('state-changed', jobId, state, () => {
			this.#updateState(jobId, state, failureCode, clearStaging);
		});
	}

	setPaused(paused: boolean): void {
		this.mutation(paused ? 'paused' : 'resumed', null, null, () => {
			const value = paused ? 1 : 0;
			return this.#database.prepare('UPDATE delivery_queue_state SET paused = ? WHERE singleton = 1 AND paused <> ?')
				.run(value, value).changes === 1;
		});
	}

	reorder(jobId: string, position: number): void {
		const id = soundscaperDeliveryId(jobId, 'job');
		const ordered = this.#database.prepare('SELECT job_id, state, position FROM delivery_queue ORDER BY position')
			.all() as Pick<SoundscaperDeliveryQueueRow, 'job_id' | 'state' | 'position'>[];
		const from = ordered.findIndex((row) => row.job_id === id);
		const target = ordered[from];
		if (!target) throw new Error('The Soundscaper delivery job does not exist.');
		if (target.state !== 'queued' && target.state !== 'needs-authorization') {
			throw new Error('Only an unstarted delivery can be reordered.');
		}
		if (!Number.isSafeInteger(position) || position < 0 || position >= ordered.length) {
			throw new RangeError('The delivery queue position is outside the queue.');
		}
		this.mutation('reordered', id, target.state, () => {
			ordered.splice(from, 1);
			ordered.splice(position, 0, target);
			const moves = ordered.flatMap((row, index) => row.position === index ? [] : [[row.job_id, index]]);
			if (moves.length === 0) return;
			this.#database.prepare(`
				UPDATE delivery_queue SET position = json_extract(move.value, '$[1]'), updated_at_ms = MAX(updated_at_ms, ?)
				FROM json_each(?) AS move WHERE delivery_queue.job_id = json_extract(move.value, '$[0]')
			`).run(this.#now(), JSON.stringify(moves));
		});
	}

	#updateState(
		jobId: string,
		state: SoundscaperDeliveryPersistedState,
		failureCode: string | null,
		clearStaging: boolean,
	): void {
		this.#database.prepare(`
			UPDATE delivery_queue SET state = ?, last_failure_code = ?, claim_id = NULL,
				progress = NULL, ${clearStaging ? 'staging_name = NULL, staging_volume_identity = NULL, staging_file_identity = NULL, staging_recovery_token = NULL, final_name = NULL, staged_byte_length = NULL, staged_sha256 = NULL,' : ''}
				updated_at_ms = MAX(updated_at_ms, ?) WHERE job_id = ?
		`).run(state, failureCode, this.#now(), jobId);
	}

	#insertEvent(
		type: string,
		jobId: string | null,
		state: SoundscaperDeliveryPersistedState | null,
	): void {
		const writes = this.#eventWrites ??= {
			advance: this.#database.prepare(`
				UPDATE delivery_queue_state SET event_sequence = event_sequence + 1 WHERE singleton = 1
				RETURNING event_sequence
			`),
			insert: this.#database.prepare(
				'INSERT INTO delivery_events (sequence, event_json, created_at_ms) VALUES (?, ?, ?)',
			),
			prune: this.#database.prepare('DELETE FROM delivery_events WHERE sequence <= ?'),
		};
		const row = writes.advance.get() as Record<string, unknown>;
		const sequence = Number(row.event_sequence);
		writes.insert.run(sequence, JSON.stringify({ type, jobId, state }), this.#now());
		if (sequence > RETAINED_EVENTS) writes.prune.run(sequence - RETAINED_EVENTS);
	}

	#appendAttemptReport(
		jobId: string,
		outcome: 'completed' | 'failed',
		failureCode: string | null,
		reportJson: string,
	): void {
		const row = this.#database.prepare('SELECT attempt FROM delivery_queue WHERE job_id = ?')
			.get(jobId) as Readonly<{ attempt: number }> | undefined;
		if (!row || !Number.isSafeInteger(row.attempt) || row.attempt < 1) {
			throw new Error('A Soundscaper delivery report requires a claimed attempt.');
		}
		this.#database.prepare(`
			INSERT INTO delivery_attempt_reports (
				job_id, attempt, outcome, failure_code, report_json, created_at_ms
			) VALUES (?, ?, ?, ?, ?, ?)
		`).run(jobId, row.attempt, outcome, failureCode, reportJson, this.#now());
	}
}

class SoundscaperDeliveryClaimRaceError extends Error {}

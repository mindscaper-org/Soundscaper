/* SPDX-License-Identifier: AGPL-3.0-only */

import type { DeliveryReport } from '../src/common/editor/delivery-report.ts';
import {
	sealSoundscaperDeliveryReportV1,
	validateSoundscaperDeliveryDescriptionV1,
	validateSoundscaperDeliveryResultV1,
	type SoundscaperDeliveryDescriptionV1,
	type SoundscaperDeliveryProjectIdentityV1,
} from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import {
	sameSoundscaperDeliveryProject,
	soundscaperDeliveryCursor,
	soundscaperDeliveryFailureCode,
	soundscaperDeliveryNonNegativeInteger,
	soundscaperDeliveryPageLimit,
	waitingSoundscaperDeliveryState,
	type SoundscaperDeliveryAttemptReportRow,
	type SoundscaperDeliveryQueueRow,
	type SoundscaperDeliverySummary,
} from './soundscaper-delivery-service-contract.ts';
import type { SoundscaperDeliveryQueueRepository } from './soundscaper-delivery-queue-repository.ts';

export interface SoundscaperDeliveryPageRequest {
	readonly currentProjectIdentity?: SoundscaperDeliveryProjectIdentityV1 | null;
	readonly limit?: number;
	readonly cursor?: string;
}

type DeliveryViewRepository = Pick<SoundscaperDeliveryQueueRepository, 'page' | 'paused' | 'attemptReportsForJobs'>;
interface DeliveryDescriptionCache {
	readonly byText: Map<string, SoundscaperDeliveryDescriptionV1>;
	characters: number;
}
interface DeliveryReportCache {
	readonly byText: Map<string, DeliveryReport>;
	characters: number;
}

const MAXIMUM_CACHED_DESCRIPTIONS = 128;
// Account for both the SQLite text and the validated description's copy of its plan.
const MAXIMUM_CACHED_DESCRIPTION_CHARACTERS = 4 * 1024 * 1024;
const MAXIMUM_CACHED_REPORTS = 128;
const MAXIMUM_CACHED_REPORT_CHARACTERS = 1024 * 1024;
const verifiedQueueDescriptions = new WeakMap<DeliveryViewRepository, DeliveryDescriptionCache>();
const verifiedQueueReports = new WeakMap<DeliveryViewRepository, DeliveryReportCache>();

export function listSoundscaperDeliverySummaries(
	repository: DeliveryViewRepository,
	request: SoundscaperDeliveryPageRequest,
): Readonly<{ entries: readonly SoundscaperDeliverySummary[]; paused: boolean; nextCursor: string | null }> {
	const limit = soundscaperDeliveryPageLimit(request.limit ?? 1_000);
	const after = request.cursor === undefined ? -1 : soundscaperDeliveryCursor(request.cursor);
	const rows = repository.page(after, limit);
	const page = rows.slice(0, limit);
	const reports = repository.attemptReportsForJobs(page.map(({ job_id }) => job_id));
	const descriptions: DeliveryDescriptionCache = verifiedQueueDescriptions.get(repository) ?? { byText: new Map(), characters: 0 };
	const reportCache: DeliveryReportCache = verifiedQueueReports.get(repository) ?? { byText: new Map(), characters: 0 };
	verifiedQueueDescriptions.set(repository, descriptions);
	verifiedQueueReports.set(repository, reportCache);
	return Object.freeze({
		entries: Object.freeze(page.map((row) => summaryFromDescription(
			row, request.currentProjectIdentity ?? null, reports.get(row.job_id) ?? [],
			readCachedDescription(descriptions, row), reportCache,
		))),
		paused: repository.paused(),
		nextCursor: rows.length > limit ? String(page.at(-1)!.position) : null,
	});
}

function readCachedDescription(cache: DeliveryDescriptionCache, row: SoundscaperDeliveryQueueRow): SoundscaperDeliveryDescriptionV1 {
	const text = String(row.description_json);
	const cached = cache.byText.get(text);
	if (cached) {
		cache.byText.delete(text);
		cache.byText.set(text, cached);
		return cached;
	}
	const description = soundscaperDeliveryDescription(row);
	const characters = text.length + description.planPayload.length;
	if (characters > MAXIMUM_CACHED_DESCRIPTION_CHARACTERS) return description;
	while (cache.byText.size >= MAXIMUM_CACHED_DESCRIPTIONS
		|| cache.characters + characters > MAXIMUM_CACHED_DESCRIPTION_CHARACTERS) {
		const [oldText, oldDescription] = cache.byText.entries().next().value!;
		cache.byText.delete(oldText);
		cache.characters -= oldText.length + oldDescription.planPayload.length;
	}
	cache.byText.set(text, description);
	cache.characters += characters;
	return description;
}

export function soundscaperDeliveryDescription(
	row: SoundscaperDeliveryQueueRow,
): SoundscaperDeliveryDescriptionV1 {
	return validateSoundscaperDeliveryDescriptionV1(JSON.parse(String(row.description_json)));
}

export function soundscaperDeliverySummary(
	row: SoundscaperDeliveryQueueRow,
	current: SoundscaperDeliveryProjectIdentityV1 | null,
	reportRows: readonly SoundscaperDeliveryAttemptReportRow[] = [],
): SoundscaperDeliverySummary {
	return summaryFromDescription(row, current, reportRows, soundscaperDeliveryDescription(row));
}

function summaryFromDescription(
	row: SoundscaperDeliveryQueueRow,
	current: SoundscaperDeliveryProjectIdentityV1 | null,
	reportRows: readonly SoundscaperDeliveryAttemptReportRow[],
	description: SoundscaperDeliveryDescriptionV1,
	reportCache?: DeliveryReportCache,
): SoundscaperDeliverySummary {
	const report = row.report_json === null ? null : readPersistedReport(row.report_json, reportCache);
	return Object.freeze({
		jobId: row.job_id,
		label: String(row.label),
		state: waitingSoundscaperDeliveryState(row.state, description.projectIdentity, current),
		attempt: Number(row.attempt),
		progress: row.progress === null ? null : Number(row.progress),
		lastFailureCode: row.last_failure_code === null ? null : String(row.last_failure_code),
		projectIdentity: description.projectIdentity,
		planFingerprint: description.planFingerprint,
		destinationGrantId: description.destinationGrantId,
		batchId: row.batch_id === null ? null : String(row.batch_id),
		batchMember: row.batch_member_json === null ? null
			: Object.freeze(JSON.parse(String(row.batch_member_json)) as Record<string, unknown>),
		report,
		reportHistory: Object.freeze(reportRows.map((entry) => {
			const attempt = soundscaperDeliveryNonNegativeInteger(entry.attempt, 'report attempt');
			if (attempt < 1 || (entry.outcome !== 'completed' && entry.outcome !== 'failed')) {
				throw new TypeError('The persisted Soundscaper delivery attempt report is invalid.');
			}
			return Object.freeze({
				attempt, outcome: entry.outcome,
				failureCode: entry.failure_code === null ? null
					: soundscaperDeliveryFailureCode(entry.failure_code),
				report: report !== null && entry.report_json === row.report_json
					? report : readPersistedReport(entry.report_json, reportCache),
			});
		})),
		result: readPersistedResult(row.result_json, description),
	});
}

function readPersistedReport(text: string, cache?: DeliveryReportCache): DeliveryReport {
	const json = String(text);
	const cached = cache?.byText.get(json);
	if (cached) return cached;
	const report = sealSoundscaperDeliveryReportV1(JSON.parse(json));
	if (!cache || json.length > MAXIMUM_CACHED_REPORT_CHARACTERS) return report;
	while (cache.byText.size >= MAXIMUM_CACHED_REPORTS || cache.characters + json.length > MAXIMUM_CACHED_REPORT_CHARACTERS) {
		const oldest = cache.byText.keys().next().value!;
		cache.byText.delete(oldest);
		cache.characters -= oldest.length;
	}
	cache.byText.set(json, report);
	cache.characters += json.length;
	return report;
}

function readPersistedResult(text: string | null, description: SoundscaperDeliveryDescriptionV1) {
	if (text === null) return null;
	const value: unknown = JSON.parse(text);
	const result = validateSoundscaperDeliveryResultV1(value);
	// The description's exact stored plan has already been checked by this view.
	if (sameSoundscaperDeliveryProject(result.projectIdentity, description.projectIdentity)
		&& result.planFingerprint === description.planFingerprint) return result;
	return validateSoundscaperDeliveryResultV1(value, description);
}

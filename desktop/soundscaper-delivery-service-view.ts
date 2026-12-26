/* SPDX-License-Identifier: AGPL-3.0-only */

import type { DeliveryReport } from '../src/common/editor/delivery-report.ts';
import {
	sealSoundscaperDeliveryReportV1,
	validateSoundscaperDeliveryDescriptionV1,
	validateSoundscaperDeliveryResultV1,
	type SoundscaperDeliveryDescriptionV1,
	type SoundscaperDeliveryProjectIdentityV1,
	type SoundscaperDeliveryResultV1,
} from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import { validateSoundscaperPersistentAudioDeliveryPlanV1 } from '../src/common/editor/soundscaper-persistent-delivery-plan-v1.ts';
import { deepFreezeExactRenderValue } from '../src/common/editor/unified-exact-render-plan-primitives.ts';
import {
	sameSoundscaperDeliveryProject,
	soundscaperDeliveryCursor,
	soundscaperDeliveryFailureCode,
	soundscaperDeliveryNonNegativeInteger,
	soundscaperDeliveryPageLimit,
	waitingSoundscaperDeliveryState,
	type SoundscaperDeliveryAttemptReportRow,
	type SoundscaperDeliveryCommittedReceipt,
	type SoundscaperDeliveryQueueRow,
	type SoundscaperDeliverySummary,
} from './soundscaper-delivery-service-contract.ts';
import type { SoundscaperDeliveryInsertItem, SoundscaperDeliveryQueueRepository } from './soundscaper-delivery-queue-repository.ts';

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
interface DeliveryValueCache<Value> {
	readonly byText: Map<string, Value>;
	characters: number;
}
type DeliveryBatchMember = NonNullable<SoundscaperDeliverySummary['batchMember']>;
interface DeliverySummaryCache {
	readonly batchMembers: DeliveryValueCache<DeliveryBatchMember>;
	readonly reports: DeliveryValueCache<DeliveryReport>;
	readonly results: DeliveryValueCache<SoundscaperDeliveryResultV1>;
}

const MAXIMUM_CACHED_DESCRIPTIONS = 128;
// Account for both the SQLite text and the validated description's copy of its plan.
const MAXIMUM_CACHED_DESCRIPTION_CHARACTERS = 4 * 1024 * 1024;
const MAXIMUM_CACHED_VALUES = 128;
const MAXIMUM_CACHED_VALUE_CHARACTERS = 1024 * 1024;
const EMPTY_REPORT_HISTORY = Object.freeze([]);
const verifiedQueueDescriptions = new WeakMap<DeliveryViewRepository, DeliveryDescriptionCache>();
const verifiedClaimPlans = new WeakMap<SoundscaperDeliveryDescriptionV1, unknown>();
const verifiedQueueValues = new WeakMap<DeliveryViewRepository, DeliverySummaryCache>();

function queueDescriptionCache(repository: DeliveryViewRepository): DeliveryDescriptionCache {
	const cached = verifiedQueueDescriptions.get(repository);
	if (cached) return cached;
	const cache: DeliveryDescriptionCache = { byText: new Map(), characters: 0 };
	verifiedQueueDescriptions.set(repository, cache);
	return cache;
}

export function listSoundscaperDeliverySummaries(
	repository: DeliveryViewRepository,
	request: SoundscaperDeliveryPageRequest,
): Readonly<{ entries: readonly SoundscaperDeliverySummary[]; paused: boolean; nextCursor: string | null }> {
	const limit = soundscaperDeliveryPageLimit(request.limit ?? 1_000);
	const after = request.cursor === undefined ? -1 : soundscaperDeliveryCursor(request.cursor);
	const { rows: page, hasMore } = repository.page(after, limit);
	const reports = repository.attemptReportsForJobs(page.map(({ job_id }) => job_id));
	const descriptions = queueDescriptionCache(repository);
	const summaryCache: DeliverySummaryCache = verifiedQueueValues.get(repository) ?? {
		batchMembers: { byText: new Map(), characters: 0 },
		reports: { byText: new Map(), characters: 0 }, results: { byText: new Map(), characters: 0 },
	};
	verifiedQueueValues.set(repository, summaryCache);
	return Object.freeze({
		entries: Object.freeze(page.map((row) => summaryFromDescription(
			row, request.currentProjectIdentity ?? null, reports.get(row.job_id) ?? EMPTY_REPORT_HISTORY,
			readCachedDescription(descriptions, row), summaryCache,
		))),
		paused: repository.paused(),
		nextCursor: hasMore ? String(page.at(-1)!.position) : null,
	});
}

function readCachedDescription(cache: DeliveryDescriptionCache, row: Pick<SoundscaperDeliveryQueueRow, 'description_json'>): SoundscaperDeliveryDescriptionV1 {
	const text = String(row.description_json);
	const cached = cache.byText.get(text);
	if (cached) {
		cache.byText.delete(text);
		cache.byText.set(text, cached);
		return cached;
	}
	const description = validateSoundscaperDeliveryDescriptionV1(JSON.parse(text));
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
	row: Pick<SoundscaperDeliveryQueueRow, 'description_json'>, repository?: DeliveryViewRepository,
): SoundscaperDeliveryDescriptionV1 {
	return repository
		? readCachedDescription(queueDescriptionCache(repository), row)
		: validateSoundscaperDeliveryDescriptionV1(JSON.parse(String(row.description_json)));
}

/** A decoded plan lives only as long as its exact, immutable description. */
export function soundscaperDeliveryClaimPlan(description: SoundscaperDeliveryDescriptionV1): unknown {
	const cached = verifiedClaimPlans.get(description);
	if (cached !== undefined) return cached;
	const plan = deepFreezeExactRenderValue(JSON.parse(description.planPayload) as unknown);
	validateSoundscaperPersistentAudioDeliveryPlanV1(plan);
	verifiedClaimPlans.set(description, plan);
	return plan;
}

export function soundscaperDeliverySummary(
	row: SoundscaperDeliveryQueueRow,
	current: SoundscaperDeliveryProjectIdentityV1 | null,
	reportRows: readonly SoundscaperDeliveryAttemptReportRow[] = EMPTY_REPORT_HISTORY,
	repository?: DeliveryViewRepository,
	receipt?: SoundscaperDeliveryCommittedReceipt,
): SoundscaperDeliverySummary {
	return summaryFromDescription(row, current, reportRows, soundscaperDeliveryDescription(row, repository), undefined, receipt);
}

export function soundscaperDeliveryEnqueuedSummary(
	{ jobId, description, batch }: SoundscaperDeliveryInsertItem,
): SoundscaperDeliverySummary {
	return Object.freeze({
		jobId,
		label: description.label,
		state: waitingSoundscaperDeliveryState('queued', description.projectIdentity, null),
		attempt: 0,
		progress: null,
		lastFailureCode: null,
		projectIdentity: description.projectIdentity,
		planFingerprint: description.planFingerprint,
		destinationGrantId: description.destinationGrantId,
		batchId: batch?.batchId ?? null,
		batchMember: batch?.member ?? null,
		report: null,
		reportHistory: EMPTY_REPORT_HISTORY,
		result: null,
	});
}

function summaryFromDescription(
	row: SoundscaperDeliveryQueueRow,
	current: SoundscaperDeliveryProjectIdentityV1 | null,
	reportRows: readonly SoundscaperDeliveryAttemptReportRow[],
	description: SoundscaperDeliveryDescriptionV1,
	summaryCache?: DeliverySummaryCache,
	receipt?: SoundscaperDeliveryCommittedReceipt,
): SoundscaperDeliverySummary {
	const committedReport = receipt && row.report_json === receipt.reportJson ? receipt.result.report : null;
	const report = committedReport ?? (row.report_json === null ? null : readPersistedReport(row.report_json, summaryCache?.reports));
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
		batchMember: row.batch_member_json === null ? null : readPersistedBatchMember(row.batch_member_json, summaryCache?.batchMembers),
		report,
		reportHistory: reportRows.length === 0 ? EMPTY_REPORT_HISTORY : Object.freeze(reportRows.map((entry) => {
			const attempt = soundscaperDeliveryNonNegativeInteger(entry.attempt, 'report attempt');
			if (attempt < 1 || (entry.outcome !== 'completed' && entry.outcome !== 'failed')) {
				throw new TypeError('The persisted Soundscaper delivery attempt report is invalid.');
			}
			return Object.freeze({
				attempt, outcome: entry.outcome,
				failureCode: entry.failure_code === null ? null
					: soundscaperDeliveryFailureCode(entry.failure_code),
				report: report !== null && entry.report_json === row.report_json
					? report : readPersistedReport(entry.report_json, summaryCache?.reports),
			});
		})),
		result: readPersistedResult(row.result_json, description, summaryCache?.results, receipt),
	});
}

function readPersistedBatchMember(text: string, cache?: DeliveryValueCache<DeliveryBatchMember>): DeliveryBatchMember {
	const json = String(text);
	const cached = cache?.byText.get(json);
	if (cached !== undefined) return cached;
	const member = JSON.parse(json) as DeliveryBatchMember;
	if (!cache || json.length > MAXIMUM_CACHED_VALUE_CHARACTERS) return Object.freeze(member);
	deepFreezeExactRenderValue(member);
	rememberPersistedValue(cache, json, member);
	return member;
}

function readPersistedReport(text: string, cache?: DeliveryValueCache<DeliveryReport>): DeliveryReport {
	const json = String(text);
	const cached = cache?.byText.get(json);
	if (cached) return cached;
	const report = sealSoundscaperDeliveryReportV1(JSON.parse(json));
	rememberPersistedValue(cache, json, report);
	return report;
}

function rememberPersistedValue<Value>(cache: DeliveryValueCache<Value> | undefined, text: string, value: Value): void {
	if (!cache || text.length > MAXIMUM_CACHED_VALUE_CHARACTERS) return;
	while (cache.byText.size >= MAXIMUM_CACHED_VALUES
		|| cache.characters + text.length > MAXIMUM_CACHED_VALUE_CHARACTERS) {
		const oldest = cache.byText.keys().next().value!;
		cache.byText.delete(oldest);
		cache.characters -= oldest.length;
	}
	cache.byText.set(text, value);
	cache.characters += text.length;
}

function readPersistedResult(
	text: string | null, description: SoundscaperDeliveryDescriptionV1,
	cache?: DeliveryValueCache<SoundscaperDeliveryResultV1>,
	receipt?: SoundscaperDeliveryCommittedReceipt,
) {
	if (text === null) return null;
	const cached = text === receipt?.resultJson ? receipt.result : cache?.byText.get(text);
	const value: unknown = cached ?? JSON.parse(text);
	const result = cached ?? validateSoundscaperDeliveryResultV1(value);
	if (!sameSoundscaperDeliveryProject(result.projectIdentity, description.projectIdentity)
		|| result.planFingerprint !== description.planFingerprint) {
		return validateSoundscaperDeliveryResultV1(value, description);
	}
	if (!cached) rememberPersistedValue(cache, text, result);
	return result;
}

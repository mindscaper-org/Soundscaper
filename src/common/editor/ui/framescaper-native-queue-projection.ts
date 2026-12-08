/* SPDX-License-Identifier: AGPL-3.0-only */

import { assertNativeMediaRelativeDestination } from '../native-media-atomic-publication.ts';
import { NATIVE_QUEUE_STATES, NATIVE_QUEUE_TASK_KINDS, type NativeQueueState, type NativeQueueTaskKind } from '../native-queue-record.ts';
import { FRAMESCAPER_PROJECT_SCHEMA_FAMILY, PROJECT_SCHEMA_VERSION, readProjectSchemaIdentity } from '../project-schema-identity.ts';
import { boundedArray, boundedText, closedRecord, exactJobId, exactOpaqueId, member, nonNegativeInteger } from './framescaper-native-services-value-validation.ts';

export interface FramescaperNativeQueueProjection {
	readonly jobId: string;
	readonly schemaFamily: typeof FRAMESCAPER_PROJECT_SCHEMA_FAMILY;
	readonly schemaVersion: typeof PROJECT_SCHEMA_VERSION;
	readonly taskKind: NativeQueueTaskKind;
	readonly projectId: string;
	readonly relativeDestination: string;
	readonly rootGrantId?: string;
	readonly state: NativeQueueState;
	readonly position: number;
	readonly progress: number | null;
	readonly attempt: number;
	readonly lastFailureCode: string | null;
}

const QUEUE_ROW_FIELDS = [
	'jobId', 'schemaFamily', 'schemaVersion', 'taskKind', 'projectId',
	'relativeDestination', 'state', 'position', 'progress', 'attempt', 'lastFailureCode',
] as const;
const QUEUE_ROW_FIELDS_WITH_ROOT = [...QUEUE_ROW_FIELDS, 'rootGrantId'] as const;

export function normalizeQueue(value: unknown, previous?: readonly FramescaperNativeQueueProjection[]): readonly FramescaperNativeQueueProjection[] {
	const rows = boundedArray(value, 100_000, 'queue');
	let unchanged = previous !== undefined && rows.length === previous.length;
	const normalized = rows.map((row, index) => {
		const prior = previous?.[index];
		if (prior && exactQueueRowMatch(row, prior)) return prior;
		unchanged = false;
		return normalizeQueueProjection(row);
	});
	return unchanged ? previous! : Object.freeze(normalized);
}

function exactQueueRowMatch(value: unknown, previous: FramescaperNativeQueueProjection): boolean {
	if (value === previous) return true;
	if (value === null || typeof value !== 'object') return false;
	const prototype = Object.getPrototypeOf(value);
	const fields = previous.rootGrantId === undefined ? QUEUE_ROW_FIELDS : QUEUE_ROW_FIELDS_WITH_ROOT;
	if (prototype !== Object.prototype && prototype !== null || Reflect.ownKeys(value).length !== fields.length) return false;
	return fields.every((field) => {
		const data = Object.getOwnPropertyDescriptor(value, field);
		return data?.enumerable === true && Object.hasOwn(data, 'value') && Object.is(data.value, previous[field]);
	});
}

export function normalizeQueueProjection(value: unknown): FramescaperNativeQueueProjection {
	const identity = readProjectSchemaIdentity(value);
	if (identity.schemaFamily !== FRAMESCAPER_PROJECT_SCHEMA_FAMILY
		|| identity.schemaVersion !== PROJECT_SCHEMA_VERSION) {
		throw new RangeError('A Framescaper native queue row requires the current project schema.');
	}
	const hasRoot = value !== null && typeof value === 'object' && Object.hasOwn(value, 'rootGrantId');
	const row = closedRecord(value, hasRoot ? QUEUE_ROW_FIELDS_WITH_ROOT : QUEUE_ROW_FIELDS, 'Framescaper native queue row');
	const jobId = exactJobId(row.jobId);
	const taskKind = member(row.taskKind, NATIVE_QUEUE_TASK_KINDS, 'queue task kind');
	const state = member(row.state, NATIVE_QUEUE_STATES, 'queue state');
	const projectId = boundedText(row.projectId, 'project id');
	assertNativeMediaRelativeDestination(row.relativeDestination);
	const position = nonNegativeInteger(row.position, 'position');
	const attempt = nonNegativeInteger(row.attempt, 'attempt');
	if (row.progress !== null && (typeof row.progress !== 'number'
		|| !Number.isFinite(row.progress) || row.progress < 0 || row.progress > 1)) {
		throw new TypeError('A Framescaper native queue progress value is invalid.');
	}
	const failure = row.lastFailureCode === null ? null : boundedText(row.lastFailureCode, 'failure code');
	return Object.freeze({
		schemaFamily: FRAMESCAPER_PROJECT_SCHEMA_FAMILY,
		schemaVersion: PROJECT_SCHEMA_VERSION,
		jobId, taskKind, projectId,
		...(hasRoot && { rootGrantId: exactOpaqueId(row.rootGrantId, 'destination grant id') }),
		relativeDestination: row.relativeDestination as string,
		state, position, progress: row.progress as number | null,
		attempt, lastFailureCode: failure,
	});
}

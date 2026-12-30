/* SPDX-License-Identifier: AGPL-3.0-only */

import { arrayOrEmpty } from '../common/foundation/array-admission.ts';
import { isNonArrayObject } from '../common/foundation/non-array-object.ts';

export function recoveryRecord(value: unknown): Record<string, unknown> | null {
	return isNonArrayObject(value)
		? value as Record<string, unknown>
		: null;
}

export function recoveryArray(value: unknown): unknown[] {
	return arrayOrEmpty(value);
}

export function recoveryRecords(value: unknown): Record<string, unknown>[] {
	return recoveryArray(value).map(recoveryRecord).filter(row => row !== null);
}

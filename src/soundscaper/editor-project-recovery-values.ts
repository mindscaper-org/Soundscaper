/* SPDX-License-Identifier: AGPL-3.0-only */

import { isObjectValue } from '../common/foundation/object-value.ts';
import { arrayOrEmpty } from '../common/foundation/array-admission.ts';

export function recoveryRecord(value: unknown): Record<string, unknown> | null {
	return isObjectValue(value) && !Array.isArray(value)
		? value as Record<string, unknown>
		: null;
}

export function recoveryArray(value: unknown): unknown[] {
	return arrayOrEmpty(value);
}

export function recoveryRecords(value: unknown): Record<string, unknown>[] {
	return recoveryArray(value).map(recoveryRecord).filter(row => row !== null);
}

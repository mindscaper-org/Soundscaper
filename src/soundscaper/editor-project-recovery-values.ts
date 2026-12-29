/* SPDX-License-Identifier: AGPL-3.0-only */

export function recoveryRecord(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
		? value as Record<string, unknown>
		: null;
}

export function recoveryArray(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

export function recoveryRecords(value: unknown): Record<string, unknown>[] {
	return recoveryArray(value).map(recoveryRecord).filter(row => row !== null);
}

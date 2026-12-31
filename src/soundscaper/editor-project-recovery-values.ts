/* SPDX-License-Identifier: AGPL-3.0-only */

/** Framescaper and Lightscaper use this dependency-free reader through their renderer allowlists. */
export function recoveryRecord(value: unknown) {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
		? value as Record<string, unknown>
		: null;
}

export function recoveryArray(value: unknown) {
	return Array.isArray(value) ? value : [];
}

export function recoveryRecords(value: unknown) {
	return recoveryArray(value).map(recoveryRecord).filter(row => row !== null);
}

/* SPDX-License-Identifier: AGPL-3.0-only */

const MAXIMUM_DESKTOP_PROJECT_TITLE_BYTES = 1_024;
const RECOVERY_SUFFIX = ' (recovered)';
const encoder = new TextEncoder();
const prefixBudget = MAXIMUM_DESKTOP_PROJECT_TITLE_BYTES - encoder.encode(RECOVERY_SUFFIX).byteLength;

/** Fit a generated recovery title without splitting a Unicode code point. */
export function soundscaperRecoveryTitle(title: string): string {
	const { read } = encoder.encodeInto(title, new Uint8Array(prefixBudget));
	return `${title.slice(0, read)}${RECOVERY_SUFFIX}`;
}

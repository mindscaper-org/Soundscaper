/* SPDX-License-Identifier: AGPL-3.0-only */

export const MAXIMUM_DESKTOP_PROJECT_TITLE_BYTES = 1_024;
const encoder = new TextEncoder();

/** Fit a generated title without splitting a Unicode code point or changing its suffix. */
export function soundscaperProjectTitleWithSuffix(title: string, suffix: string): string {
	const prefixBudget = MAXIMUM_DESKTOP_PROJECT_TITLE_BYTES - encoder.encode(suffix).byteLength;
	if (prefixBudget < 0) throw new RangeError('The project copy suffix exceeds the desktop title limit.');
	const { read } = encoder.encodeInto(title, new Uint8Array(prefixBudget));
	return `${title.slice(0, read)}${suffix}`;
}

export function soundscaperRecoveryTitle(title: string): string {
	return soundscaperProjectTitleWithSuffix(title, ' (recovered)');
}

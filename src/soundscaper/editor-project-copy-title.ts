/* SPDX-License-Identifier: AGPL-3.0-only */

export const MAXIMUM_DESKTOP_PROJECT_TITLE_BYTES = 1_024;
const encoder = new TextEncoder();

export function assertSoundscaperDesktopProjectTitleLength(title: string): void {
	if (title.length > MAXIMUM_DESKTOP_PROJECT_TITLE_BYTES || (title.length * 3 > MAXIMUM_DESKTOP_PROJECT_TITLE_BYTES
		&& encoder.encode(title).byteLength > MAXIMUM_DESKTOP_PROJECT_TITLE_BYTES)) {
		throw new RangeError('The desktop project name must fit within 1,024 UTF-8 bytes.');
	}
}

/** Fit a generated title without splitting a Unicode code point or changing its suffix. */
export function soundscaperProjectTitleWithSuffix(title: string, suffix: string) {
	const prefixBudget = MAXIMUM_DESKTOP_PROJECT_TITLE_BYTES - encoder.encode(suffix).byteLength;
	if (prefixBudget < 0) throw new RangeError('The project copy suffix exceeds the desktop title limit.');
	// Each UTF-16 code unit accounts for at most three UTF-8 bytes, including replacement characters.
	if (title.length * 3 <= prefixBudget) return `${title}${suffix}`;
	const { read } = encoder.encodeInto(title, new Uint8Array(prefixBudget));
	return `${title.slice(0, read)}${suffix}`;
}

export function soundscaperRecoveryTitle(title: string) {
	return soundscaperProjectTitleWithSuffix(title, ' (recovered)');
}

/** Fit a desktop catalog label while preserving the complete title in the project document. */
export function soundscaperDesktopCatalogProjectName(title: string) {
	if (soundscaperProjectTitleWithSuffix(title, '') === title) return title;
	return soundscaperProjectTitleWithSuffix(title.trimStart(), '…');
}

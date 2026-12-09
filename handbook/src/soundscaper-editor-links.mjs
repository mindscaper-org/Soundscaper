/* SPDX-License-Identifier: AGPL-3.0-only */

import { localePath } from '../../src/common/i18n/locales.js';

export function soundscaperEditorUrl(locale = 'en') {
	return `https://soundscaper.org${localePath(locale)}`;
}

export const DEFAULT_SOUNDSCAPER_EDITOR_URL = soundscaperEditorUrl();

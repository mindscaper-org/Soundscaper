/* SPDX-License-Identifier: AGPL-3.0-only */

import { EDITOR_ENGLISH_COPY } from '../../src/common/i18n/editor-copy-inventory.ts';
import { FREESOUND_ATTRIBUTION_ENGLISH_COPY } from '../../src/common/i18n/freesound-attribution-copy.js';
import { NYQUIST_BUNDLED_CONTROL_COPY } from '../../src/common/editor/ui/dialogs/nyquist-bundled-control-copy.ts';
import { AUDIOCOM_COPY_BY_LOCALE } from '../../src/common/i18n/audiocom-copy.ts';
import { ACX_COMPLIANCE_COPY } from '../../src/common/i18n/editor-acx-compliance-copy.ts';
import { EXPORT_FORMAT_TOOLTIP_COPY } from '../../src/common/i18n/export-format-tooltip-copy.ts';
import { EXPORT_CODEC_OPTION_COPY } from '../../src/common/i18n/export-codec-option-copy.ts';

const freesoundAttribution = Object.fromEntries(Object.entries(FREESOUND_ATTRIBUTION_ENGLISH_COPY)
	.map(([key, value]) => [`ui.freesoundAttribution.${key}`, value]));

/** Build-time inventory includes copy owned by lazy surfaces without bundling it eagerly. */
export const EDITOR_COPY_AUDIT_INVENTORY = Object.freeze({
	...EDITOR_ENGLISH_COPY,
	...Object.fromEntries(Object.entries(ACX_COMPLIANCE_COPY).map(([key, value]) => [`ui.acxCompliance.${key}`, value])),
	...Object.fromEntries(Object.entries(NYQUIST_BUNDLED_CONTROL_COPY).map(([key, value]) => [`ui.nyquistBundled.${key}`, value])),
	...freesoundAttribution,
	...Object.fromEntries(Object.entries(AUDIOCOM_COPY_BY_LOCALE.en).map(([key, value]) => [`ui.audiocom.${key}`, value])),
	...Object.fromEntries(Object.entries(EXPORT_FORMAT_TOOLTIP_COPY).map(([key, value]) => [`ui.menuTooltips.${key}`, value])),
	...Object.fromEntries(Object.entries(EXPORT_CODEC_OPTION_COPY).map(([key, value]) => [`ui.exportCodecOptions.${key}`, value])),
});

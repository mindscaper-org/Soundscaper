/* SPDX-License-Identifier: AGPL-3.0-only */

import { dialogSettingsFromDeliveryTarget } from '../export-preset-model.ts';

/** Explicit delivery choices replace imported automatic bounds for that axis. */
export function changeVideoDeliveryDialogSetting(
	settings: Readonly<Record<string, unknown>>,
	name: string,
	value: unknown,
): Readonly<Record<string, unknown>> {
	const patch = name === 'deliveryTarget' ? dialogSettingsFromDeliveryTarget(value) : null;
	const next: Record<string, unknown> = { ...settings, ...patch, [name]: value };
	const editedSize = name === 'canvasWidth' || name === 'canvasHeight';
	if (editedSize || name === 'deliveryTarget') {
		// An explicit return to Auto overrides the dimensions suggested by the target.
		next.canvasSizeAutomatic = editedSize && next.canvasWidth === '' && next.canvasHeight === '';
	}
	if (editedSize || (patch?.canvasWidth != null && patch.canvasWidth !== '')) {
		next.canvasMaximumWidth = null;
		next.canvasMaximumHeight = null;
	}
	if (name === 'canvasFrameRate') {
		next.canvasFrameRateExact = null;
		next.canvasMaximumFrameRate = null;
	}
	return next;
}

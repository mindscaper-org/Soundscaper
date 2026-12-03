/* SPDX-License-Identifier: AGPL-3.0-only */

import { assertWmvAudioGeometry, assertWmvGeometry, isWmvExportFormat, type WmvAudioGeometry, type WmvExportFormat, type WmvGeometry } from './wmv-profile.ts';
import { assertLegacyVideoDeliveryAudio, assertLegacyVideoDeliveryGeometry, isLegacyVideoDelivery, type LegacyVideoDelivery } from './legacy-video-delivery.ts';

export type BundledVideoDelivery = WmvExportFormat | LegacyVideoDelivery;

export function isBundledVideoDelivery(value: unknown): value is BundledVideoDelivery {
	return isWmvExportFormat(value) || isLegacyVideoDelivery(value);
}

export function assertBundledVideoGeometry(format: BundledVideoDelivery, geometry: WmvGeometry): void {
	if (isWmvExportFormat(format)) assertWmvGeometry(geometry);
	else assertLegacyVideoDeliveryGeometry(format, geometry);
}

export function assertBundledVideoAudio(format: BundledVideoDelivery, audio: WmvAudioGeometry): void {
	assertWmvAudioGeometry(audio);
	if (isLegacyVideoDelivery(format)) assertLegacyVideoDeliveryAudio(format, audio);
}

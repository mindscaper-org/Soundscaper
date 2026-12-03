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

export function assertBundledVideoFrameCount(frameCount: number, { num, den }: WmvGeometry['frameRate']): void {
	if (!Number.isSafeInteger(frameCount) || frameCount < 1 || frameCount > 3600 * num / den) {
		throw new RangeError('Bundled video export requires at least one picture and a duration up to one hour.');
	}
}

/* SPDX-License-Identifier: AGPL-3.0-only */

export const tracktionSnapshotPcmBytes = 64 * 1024 * 1024;
export const tracktionSnapshotArchiveBytes = 65 * 1024 * 1024;
const stereoFloatFrameBytes = 8;

export interface TracktionCutPreview {
	readonly trackId: string;
	readonly start: number;
	readonly end: number;
}

export interface TracktionSnapshotRenderRange {
	readonly start: number;
	readonly end: number;
	readonly cutPreview?: TracktionCutPreview;
}

export interface TracktionSnapshotRenderRequest extends TracktionSnapshotRenderRange {
	readonly id: string;
	readonly archive: ArrayBuffer;
}

export function isTracktionSnapshotRenderRange(start: unknown, end: unknown): boolean {
	return typeof start === 'number' && Number.isSafeInteger(start) && start >= 0
		&& typeof end === 'number' && Number.isSafeInteger(end) && end > start
		&& (end - start) * stereoFloatFrameBytes <= tracktionSnapshotPcmBytes;
}

export function isTracktionCutPreviewTrack(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0 && value.length <= 512;
}

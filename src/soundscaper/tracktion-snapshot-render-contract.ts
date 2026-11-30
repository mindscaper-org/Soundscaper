/* SPDX-License-Identifier: AGPL-3.0-only */

export const tracktionSnapshotPcmBytes = 64 * 1024 * 1024;
export const tracktionRenderReadBytes = 1024 * 1024;
export const tracktionWebRenderFileBytes = 0x7fff_ffff;

export interface TracktionWebRenderDestination {
	readonly maximumBytes: number;
	readonly handle?: FileSystemFileHandle;
	readonly requireStorage?: true;
	readonly onProgress?: (value: number) => void;
}

export type TracktionWebRenderProgress = Readonly<{ id: number; renderProgress: number }>;

export interface TracktionRenderFile {
	readonly id: string;
	readonly size: number;
}

export interface TracktionCutPreview {
	readonly trackId: string;
	readonly start: number;
	readonly end: number;
}

export interface TracktionRenderClipInput {
	readonly end: number;
	readonly isolateStart: boolean;
}

export interface TracktionSnapshotRenderRange {
	readonly start: number;
	readonly end: number;
	readonly cutPreview?: TracktionCutPreview;
	readonly clipInput?: TracktionRenderClipInput;
	readonly playbackRate?: number;
	readonly includeTrackPan?: false;
}

export function isTracktionPreparedSpeedRender(end: number, playbackRate: unknown): playbackRate is number {
	return typeof playbackRate === 'number' && playbackRate >= 0.5 && playbackRate <= 2
		&& isTracktionSnapshotRenderRange(0, end)
		&& isTracktionSnapshotRenderRange(0, Math.round(end / playbackRate));
}

export function tracktionRenderFrameCount({ start, end, playbackRate = 1 }: TracktionSnapshotRenderRange): number {
	return Math.round((end - start) / playbackRate);
}

export function isTracktionSnapshotRenderRange(start: unknown, end: unknown, channelCount = 2): boolean {
	return typeof start === 'number' && typeof end === 'number' && isTracktionFileRenderRange(start, end, channelCount)
		&& tracktionRenderPcmBytes(start, end, channelCount) <= tracktionSnapshotPcmBytes;
}

export function isTracktionFileRenderRange(start: unknown, end: unknown, channelCount = 2): boolean {
	return Number.isInteger(channelCount) && channelCount >= 2 && channelCount <= 32
		&& typeof start === 'number' && Number.isSafeInteger(start) && start >= 0
		&& typeof end === 'number' && Number.isSafeInteger(end) && end > start
		&& Number.isSafeInteger(tracktionRenderPcmBytes(start, end, channelCount) + 4096);
}

export function tracktionRenderPcmBytes(start: number, end: number, channelCount = 2): number {
	return (end - start) * channelCount * Float32Array.BYTES_PER_ELEMENT;
}

export function isTracktionCutPreviewTrack(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0 && value.length <= 512;
}

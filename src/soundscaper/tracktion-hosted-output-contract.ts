/* SPDX-License-Identifier: AGPL-3.0-only */

export const TRACKTION_HOSTED_OUTPUT_MAX_BLOCKS = 16;

export function isTracktionHostedOutputRate(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 8_000 && value <= 192_000;
}

export type TracktionHostedOutputCommand =
	| Readonly<{ kind: 'prepareHostedOutput'; sampleRate: number }>
	| Readonly<{ kind: 'readHostedOutput'; blocks: number }>
	| Readonly<{ kind: 'completeHostedPlayback' }>;

export interface TracktionHostedOutputPacket<Pcm = ArrayBuffer> {
	readonly frames: number;
	readonly ended: boolean;
	readonly pcm: Pcm;
}

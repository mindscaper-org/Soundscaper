/* SPDX-License-Identifier: AGPL-3.0-only */

export type SndfileImportRequest = { type: 'open'; file: Blob } | { type: 'read'; frames: number };
export type SndfileImportResponse =
	| { type: 'opened'; sampleRate: number; channelCount: number; frameCount: number }
	| { type: 'pcm'; channels: Float32Array<ArrayBuffer>[] }
	| { type: 'declined' }
	| { type: 'unavailable' }
	| { type: 'error'; message: string };
